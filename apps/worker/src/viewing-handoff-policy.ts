import type { JobsOptions } from 'bullmq';

/**
 * Retry policy for the two worker → wa-runner handoff queues
 * (`wa-outbound-handoff`, `viewing-notification-handoff`).
 *
 * The receiver negative-acks (throws) for states that can last indefinitely:
 * the agent is not wired (wireAgent skips an agent whose subscription lapsed)
 * and the transport is down. So the retry curve, not the receiver, decides how
 * long a permanently rejected handoff keeps costing us. It used to decide
 * badly: viewing notifications ran 1_000_000 attempts at a fixed 30s (~347
 * days) with removeOnFail: false, and every buyer_reminder attempt opens a
 * dedicated Postgres session, so one poison pill burned ~2 sessions a minute
 * for a year against a receiver with concurrency 8.
 *
 * Two facts set the numbers:
 *
 *  - Surviving a runner outage does NOT need a large attempt budget. A job
 *    with no consumer sits in Redis `waiting` and burns no attempts, so a
 *    bounded budget still rides out a runner that is down for days. Attempts
 *    are only spent while the runner is UP and rejecting.
 *  - Recovery from "agent not wired" is driven by wa-runner's reconcileAgents
 *    loop (WA_RECONCILE_INTERVAL_MS, default 300_000 ms) and lazy hydration on
 *    connect. A wait longer than that cadence is pure added latency: the agent
 *    may have been re-wired hours before the next attempt fires.
 *
 * Hence exponential from 5s (cheap fast retries cover the boot/hydration race)
 * capped at the 5 minute reconcile cadence, with a finite attempt budget and
 * finite failure retention, so a poison pill is reaped and reported to Sentry
 * instead of retrying silently forever.
 *
 * BullMQ resolves a custom backoff strategy on the CONSUMING Worker, so the
 * curve itself is computed by apps/wa-runner/src/durable-handoff.ts. worker and
 * wa-runner are separate apps with no shared workspace package; the curve is
 * mirrored here for the producer-side contract and pinned by identical
 * assertions in tests/viewing-handoff-policy.test.ts and
 * apps/wa-runner/tests/durable-handoff.test.ts.
 */
export const HANDOFF_BACKOFF_TYPE = 'capped-exponential';
export const HANDOFF_BACKOFF_BASE_MS = 5_000;
export const HANDOFF_BACKOFF_CAP_MS = 300_000;

/**
 * Attempt budgets. With the curve above the waits are 5s, 10s, 20s, 40s, 80s,
 * 160s, then 300s forever.
 *
 * wa-outbound carries first-touch buyer replies: 12 attempts ≈ 30 min, which
 * covers a runner restart plus six reconcile cycles. Past that a reply is
 * better reported as failed than delivered, so the agent is not answering a
 * buyer who moved on hours ago.
 *
 * Viewing notifications tolerate more latency (the viewing itself is in the
 * future, and agent_new_request also has an independent email leg), so 24
 * attempts ≈ 90 min. Even at that budget a poison-pill buyer_reminder opens 24
 * Postgres sessions in its whole life instead of 2 per minute for a year.
 */
export const WA_OUTBOUND_HANDOFF_ATTEMPTS = 12;
export const VIEWING_HANDOFF_ATTEMPTS = 24;

/** Bounded failure retention: recent failures stay inspectable, old ones go. */
export const HANDOFF_REMOVE_ON_FAIL = 10_000;

/**
 * `delay * 2^(retry - 1)`, clamped to the cap. BullMQ calls its backoff
 * strategy with `attemptsMade + 1`, so retry 1 is the first wait after the
 * first failure.
 */
export function cappedExponentialDelayMs(
  retry: number,
  base = HANDOFF_BACKOFF_BASE_MS,
  cap = HANDOFF_BACKOFF_CAP_MS,
): number {
  const n = Math.max(1, Math.floor(retry));
  // 2 ** (n - 1) overflows to Infinity long before n gets large; taking the
  // min first keeps the cap authoritative for every attempt number BullMQ can
  // hand us, so the curve can never return Infinity or NaN.
  return Math.min(cap, Math.round(base * 2 ** (n - 1)));
}

function handoffJobOptions(jobId: string, attempts: number): JobsOptions {
  return {
    jobId,
    attempts,
    backoff: { type: HANDOFF_BACKOFF_TYPE, delay: HANDOFF_BACKOFF_BASE_MS },
    // Completed jobs are retained long enough for an outbox retry after a lost
    // Queue.add response to observe the same jobId and deduplicate.
    removeOnComplete: 10_000,
    removeOnFail: HANDOFF_REMOVE_ON_FAIL,
  };
}

export function viewingHandoffJobOptions(jobId: string): JobsOptions {
  return handoffJobOptions(jobId, VIEWING_HANDOFF_ATTEMPTS);
}

export function waOutboundHandoffJobOptions(jobId: string): JobsOptions {
  return handoffJobOptions(jobId, WA_OUTBOUND_HANDOFF_ATTEMPTS);
}

/** Same budget, but a whole AI turn runs inside it: replies people wrote go first. */
export function threadResumeJobOptions(jobId: string): JobsOptions {
  return { ...waOutboundHandoffJobOptions(jobId), priority: 10 };
}

/**
 * The `viewing-reminder` queue carried a third copy of the uncapped curve
 * (20 attempts, builtin exponential from 5s), so its last wait landed about 30
 * days out. That is worse here than on the handoff queues: a reminder exists to
 * fire BEFORE a viewing, so an attempt made days later is not a late delivery,
 * it is a confusing message about an appointment that already happened.
 *
 * 8 attempts on the shared capped curve is ~10 minutes end to end (5s, 10s,
 * 20s, 40s, 80s, 160s, 300s). Past that the reminder has lost its purpose and
 * belongs in the failed set, where the `failed` handler reports it, rather than
 * in a month-long retry nobody is watching.
 *
 * Unlike the handoff queues this one is consumed by the worker itself, so the
 * strategy under HANDOFF_BACKOFF_TYPE is registered on that Worker in index.ts.
 */
export const VIEWING_REMINDER_ATTEMPTS = 8;

export function viewingReminderJobOptions(jobId: string): JobsOptions {
  return {
    jobId,
    attempts: VIEWING_REMINDER_ATTEMPTS,
    backoff: { type: HANDOFF_BACKOFF_TYPE, delay: HANDOFF_BACKOFF_BASE_MS },
    removeOnComplete: 10_000,
    removeOnFail: HANDOFF_REMOVE_ON_FAIL,
  };
}

/**
 * Same reasoning as clampLegacyHandoffRetries in wa-runner: a delayed reminder
 * already in Redis keeps the options it was enqueued with, and some of those
 * are scheduled days ahead, so without this the old 30-day tail outlives the
 * deploy. BullMQ reads the retry decision off the in-memory Job, so rewriting
 * its opts on the way in retires the legacy curve on the next attempt. A no-op
 * for anything enqueued by the current producer.
 */
export function clampLegacyReminderRetries(job: { opts: JobsOptions }): void {
  const opts = job.opts;
  if ((opts.attempts ?? 1) > VIEWING_REMINDER_ATTEMPTS) {
    opts.attempts = VIEWING_REMINDER_ATTEMPTS;
  }
  const backoff = opts.backoff;
  if (
    typeof backoff !== 'object' ||
    backoff === null ||
    backoff.type !== HANDOFF_BACKOFF_TYPE
  ) {
    opts.backoff = {
      type: HANDOFF_BACKOFF_TYPE,
      delay: HANDOFF_BACKOFF_BASE_MS,
    };
  }
  if (opts.removeOnFail === false || opts.removeOnFail === undefined) {
    opts.removeOnFail = HANDOFF_REMOVE_ON_FAIL;
  }
}

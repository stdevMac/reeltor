import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  HANDOFF_BACKOFF_CAP_MS,
  HANDOFF_BACKOFF_BASE_MS,
  HANDOFF_BACKOFF_TYPE,
  cappedExponentialDelayMs,
  clampLegacyReminderRetries,
  viewingHandoffJobOptions,
  viewingReminderJobOptions,
  waOutboundHandoffJobOptions,
} from '../src/viewing-handoff-policy';

/**
 * The two worker → wa-runner handoff queues previously retried on curves that
 * were not survivable:
 *
 *  - viewing-notification-handoff: 1_000_000 attempts at a fixed 30s (347 days)
 *    with removeOnFail: false, so a permanently rejected notification (agent
 *    not wired, subscription lapsed) re-ran ~2x/minute for a year. Every
 *    buyer_reminder attempt opens a dedicated Postgres session, and the
 *    receiver's concurrency is 8, so a handful of poison pills starved real
 *    notifications.
 *  - wa-outbound-handoff: 20 attempts of UNCAPPED exponential from 5s, so
 *    attempt 15 was ~22h out and attempt 20 ~30 days out, on the queue that
 *    carries first-touch buyer replies.
 *
 * These assertions are written against the computed delay curve and the
 * exhaustion budget rather than the literal option values, so the property
 * that matters (bounded, plateaued, reaped) survives re-tuning.
 */

/** Sum of the waits BullMQ inserts between `attempts` tries of one job. */
function retryWindowMs(attempts: number): number {
  let total = 0;
  for (let retry = 1; retry < attempts; retry += 1) {
    total += cappedExponentialDelayMs(retry);
  }
  return total;
}

const MINUTE = 60_000;

describe('capped exponential handoff backoff', () => {
  it('ramps from the base delay by doubling', () => {
    // BullMQ calls the strategy with attemptsMade + 1, so retry 1 is the first
    // wait a failed job sees.
    expect(cappedExponentialDelayMs(1)).toBe(HANDOFF_BACKOFF_BASE_MS);
    expect(cappedExponentialDelayMs(2)).toBe(HANDOFF_BACKOFF_BASE_MS * 2);
    expect(cappedExponentialDelayMs(3)).toBe(HANDOFF_BACKOFF_BASE_MS * 4);
    expect(cappedExponentialDelayMs(4)).toBe(HANDOFF_BACKOFF_BASE_MS * 8);
  });

  it('plateaus at the runner reconcile cadence instead of doubling forever', () => {
    // wa-runner re-wires agents every WA_RECONCILE_INTERVAL_MS (default 5 min),
    // so a wait longer than that only adds latency after recovery.
    expect(HANDOFF_BACKOFF_CAP_MS).toBe(5 * MINUTE);
    for (let retry = 1; retry <= 64; retry += 1) {
      expect(cappedExponentialDelayMs(retry)).toBeLessThanOrEqual(
        HANDOFF_BACKOFF_CAP_MS,
      );
    }
    // The uncapped curve would be ~22h here; the capped one is one cadence.
    expect(cappedExponentialDelayMs(15)).toBe(HANDOFF_BACKOFF_CAP_MS);
    expect(cappedExponentialDelayMs(1_000)).toBe(HANDOFF_BACKOFF_CAP_MS);
  });

  it('never goes backwards and never returns a non-finite delay', () => {
    let previous = 0;
    for (let retry = 1; retry <= 200; retry += 1) {
      const delay = cappedExponentialDelayMs(retry);
      expect(Number.isFinite(delay)).toBe(true);
      expect(delay).toBeGreaterThanOrEqual(previous);
      previous = delay;
    }
  });
});

describe('viewing-notification handoff job options', () => {
  const options = viewingHandoffJobOptions('viewing-request_v1');

  it('keeps the outbox dedupe key as the job id', () => {
    expect(options.jobId).toBe('viewing-request_v1');
  });

  it('bounds the attempt budget instead of retrying for a year', () => {
    expect(typeof options.attempts).toBe('number');
    expect(options.attempts!).toBeGreaterThan(1);
    expect(options.attempts!).toBeLessThanOrEqual(50);
    const window = retryWindowMs(options.attempts!);
    // Long enough to ride out a runner restart plus several reconcile cycles,
    // short enough that a permanent rejection is reported the same hour.
    expect(window).toBeGreaterThan(30 * MINUTE);
    expect(window).toBeLessThan(2 * 60 * MINUTE);
  });

  it('reaps failures instead of retaining every one forever', () => {
    expect(options.removeOnFail).not.toBe(false);
    expect(typeof options.removeOnFail).toBe('number');
    expect(Number.isFinite(options.removeOnFail as number)).toBe(true);
  });

  it('retains completions long enough to dedupe a lost Queue.add response', () => {
    expect(options.removeOnComplete).toBe(10_000);
  });

  it('asks for the capped strategy, not the unbounded builtin', () => {
    expect(options.backoff).toEqual({
      type: HANDOFF_BACKOFF_TYPE,
      delay: HANDOFF_BACKOFF_BASE_MS,
    });
    expect(HANDOFF_BACKOFF_TYPE).not.toBe('exponential');
    expect(HANDOFF_BACKOFF_TYPE).not.toBe('fixed');
  });
});

describe('wa-outbound handoff job options', () => {
  const options = waOutboundHandoffJobOptions('wa-outbound_message-1');

  it('shares the viewing curve but a tighter budget', () => {
    const viewing = viewingHandoffJobOptions('viewing-request_v1');
    expect(options.backoff).toEqual(viewing.backoff);
    // A first-touch buyer reply that lands hours late is worse than one that
    // visibly failed, so this queue gives up sooner than viewing notifications.
    expect(options.attempts!).toBeLessThan(viewing.attempts!);
    const window = retryWindowMs(options.attempts!);
    expect(window).toBeGreaterThan(20 * MINUTE);
    expect(window).toBeLessThan(45 * MINUTE);
  });

  it('reaps failures and keeps the dedupe key', () => {
    expect(options.jobId).toBe('wa-outbound_message-1');
    expect(typeof options.removeOnFail).toBe('number');
  });
});

describe('worker entrypoint', () => {
  const source = readFileSync(
    fileURLToPath(new URL('../src/index.ts', import.meta.url)),
    'utf8',
  );

  it('publishes wa-outbound through the shared policy, not an inline twin', () => {
    // The inline copy in index.ts drifted from durable-handoff.ts and carried
    // the same uncapped exponential; one definition per app is the fix.
    expect(source).toMatch(
      /notificationsQueue\.add\(\s*NOTIFICATION_JOBS\.MESSAGING_OUTBOUND,\s*data,\s*waOutboundHandoffJobOptions\(/,
    );
  });

  it('publishes viewing notifications through the shared policy', () => {
    expect(source).toMatch(/viewingHandoffJobOptions\(jobId\)/);
  });

  it('publishes viewing reminders through the shared policy', () => {
    // The third copy of the uncapped curve. It outlived the other two because
    // it lives on a worker-local queue rather than a handoff queue.
    expect(source).toMatch(/\.\.\.viewingReminderJobOptions\(jobId\)/);
    // Scoped to this producer on purpose. The builtin exponential is still the
    // right choice on scrape/import/classify/process-video, which run 2 to 8
    // attempts off a 15s or 30s base; the defect was the unbounded tail here,
    // not the strategy itself.
    const at = source.indexOf('notificationsQueue.add(\n      NOTIFICATION_JOBS.VIEWING_REMINDER');
    // Guard the guard: a -1 here would make the slice below vacuously pass.
    expect(at).toBeGreaterThan(-1);
    expect(source.slice(at, at + 400)).not.toMatch(/type: 'exponential'/);
  });

  it('registers the capped strategy on the worker-local reminder consumer', () => {
    // A custom backoff type is resolved by the CONSUMING worker. Producing
    // jobs under HANDOFF_BACKOFF_TYPE without registering it here would leave
    // every reminder retry falling back to BullMQ's default.
    expect(source).toMatch(/backoffStrategy: \(attemptsMade: number\) =>/);
    expect(source).toMatch(/clampLegacyReminderRetries\(job(?:\s+as\s+Job)?\)/);
  });
});

describe('viewing-reminder retry policy', () => {
  const options = viewingReminderJobOptions('viewing-reminder_v1');

  it('rides the shared capped curve, not the builtin exponential', () => {
    expect(options.backoff).toEqual({
      type: HANDOFF_BACKOFF_TYPE,
      delay: HANDOFF_BACKOFF_BASE_MS,
    });
  });

  it('gives up while the reminder can still be about a future viewing', () => {
    // A reminder fires BEFORE a viewing. The old curve's last wait was ~30 days
    // out, so a retry would announce an appointment that already happened.
    const window = retryWindowMs(options.attempts!);
    expect(window).toBeGreaterThan(5 * MINUTE);
    expect(window).toBeLessThan(20 * MINUTE);
  });

  it('keeps the dedupe key and reaps failures', () => {
    expect(options.jobId).toBe('viewing-reminder_v1');
    expect(typeof options.removeOnFail).toBe('number');
  });

  it('retires a legacy 30-day curve already sitting in Redis', () => {
    // Reminders are enqueued with a delay, so jobs scheduled before this deploy
    // outlive it and would otherwise keep the uncapped opts they were born with.
    const legacy = {
      opts: {
        attempts: 20,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnFail: false as const,
      },
    };

    clampLegacyReminderRetries(legacy);

    expect(legacy.opts.attempts).toBe(options.attempts);
    expect(legacy.opts.backoff).toEqual({
      type: HANDOFF_BACKOFF_TYPE,
      delay: HANDOFF_BACKOFF_BASE_MS,
    });
    expect(legacy.opts.removeOnFail).toBe(options.removeOnFail);
  });

  it('leaves a job enqueued by the current producer untouched', () => {
    const current = { opts: { ...viewingReminderJobOptions('viewing-reminder_v2') } };
    const before = JSON.stringify(current.opts);

    clampLegacyReminderRetries(current);

    expect(JSON.stringify(current.opts)).toBe(before);
  });
});

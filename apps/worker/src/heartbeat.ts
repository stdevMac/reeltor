/**
 * Worker heartbeat payload + queue-age helpers.
 *
 * Heartbeat value is JSON (not a bare ISO string) so the Docker healthcheck can
 * fail on a wedged video queue even when the process is still writing fresh
 * timestamps. Shape:
 *
 *   { "at": "<iso>", "queues": { "process-video": { "oldestWaitingAgeMs": N|null }, ... } }
 *
 * Legacy bare-ISO values remain parseable by healthcheck /api/ready consumers.
 */

export type QueueAgeSnapshot = {
  oldestWaitingAgeMs: number | null;
  /**
   * ISO instant of the last job activity (completed OR failed) on this queue.
   * The healthcheck uses it to distinguish a wedged queue (old waiter + no
   * recent activity) from a healthy deep backlog (old waiter but still finishing
   * jobs). Absent when no activity has been recorded this process lifetime —
   * consumers MUST treat absence as "unknown" and fall back to absolute age.
   */
  lastActivityAt?: string | null;
};

export type HeartbeatPayload = {
  at: string;
  queues: Record<string, QueueAgeSnapshot>;
};

/** Queues whose oldest waiter is recorded in the heartbeat (ops visibility). */
export const HEARTBEAT_QUEUE_NAMES = [
  'media',
  'imports',
  'notifications',
] as const;

export type HeartbeatQueueName = (typeof HEARTBEAT_QUEUE_NAMES)[number];

/** Video queue stuck threshold for Docker healthcheck failure (30 min). */
export const MAX_VIDEO_WAITING_AGE_MS = 30 * 60 * 1000;

export function serializeHeartbeat(payload: HeartbeatPayload): string {
  return JSON.stringify(payload);
}

export function buildHeartbeatPayload(
  at: string,
  queues: Record<string, QueueAgeSnapshot> = {},
): HeartbeatPayload {
  return { at, queues };
}

/**
 * Minimal BullMQ Queue surface needed to measure the oldest waiter.
 * Tests pass a fake; production passes a real Queue (cast at the call site —
 * BullMQ's JobType-narrowed getJobs is not assignable to a string[] param).
 */
export type WaitingAgeQueue = {
  name: string;
  getJobs: (
    types: 'waiting'[],
    start: number,
    end: number,
    asc: boolean,
  ) => Promise<Array<{ timestamp: number }>>;
};

/**
 * Age (ms) of the oldest job in `waiting` state, or null when the queue is empty.
 * Delayed jobs are intentionally excluded — they are not ready to run yet.
 */
export async function oldestWaitingAgeMs(
  queue: WaitingAgeQueue,
  now: number = Date.now(),
): Promise<number | null> {
  // asc=true → oldest timestamp first; end=0 → only the first job.
  const jobs = await queue.getJobs(['waiting'], 0, 0, true);
  const job = jobs[0];
  if (!job) return null;
  return Math.max(0, now - job.timestamp);
}

export async function collectQueueAges(
  queues: WaitingAgeQueue[],
  now: number = Date.now(),
): Promise<Record<string, QueueAgeSnapshot>> {
  const out: Record<string, QueueAgeSnapshot> = {};
  await Promise.all(
    queues.map(async (q) => {
      out[q.name] = { oldestWaitingAgeMs: await oldestWaitingAgeMs(q, now) };
    }),
  );
  return out;
}

/**
 * Fold per-queue last-activity timestamps (epoch ms — updated from the worker's
 * 'completed' AND 'failed' events; a processing-and-failing worker is not
 * wedged) into their age snapshots as ISO `lastActivityAt`. Queues with no
 * recorded activity are left untouched (legacy shape), so the healthcheck falls
 * back to absolute-age for them.
 */
export function mergeQueueActivity(
  queues: Record<string, QueueAgeSnapshot>,
  activityMs: Record<string, number>,
): Record<string, QueueAgeSnapshot> {
  const out: Record<string, QueueAgeSnapshot> = {};
  for (const [name, snap] of Object.entries(queues)) {
    const ms = activityMs[name];
    out[name] =
      typeof ms === 'number' && Number.isFinite(ms)
        ? { ...snap, lastActivityAt: new Date(ms).toISOString() }
        : snap;
  }
  return out;
}

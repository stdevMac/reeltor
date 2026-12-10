/**
 * BullMQ Worker options for the process-video queue, extracted so the
 * money-safety knobs can be asserted in a unit test without booting Redis.
 *
 * Two layers protect the (expensive) Veo render from being billed twice:
 *
 *  - lockDuration (20 min): a HEALTHY render that runs long keeps its lock
 *    auto-renewed by BullMQ while the process is alive, so it is never flagged
 *    stalled. The generous window only matters for the dead-worker case below.
 *
 *  - maxStalledCount: 0: a worker that crashes / OOMs / is redeployed mid-render
 *    is NOT an app throw, so processVideo's non-retryable machinery can't catch
 *    it. Left at the default (1) BullMQ's stalled checker would re-queue the job
 *    and re-run processVideo from scratch — regenerating and RE-BILLING every
 *    clip (processVideo's guard allows status='processing'). With 0, the FIRST
 *    stall fails the job as an UnrecoverableError ("job stalled more than
 *    allowable limit"); the worker's `failed` handler refunds on
 *    err.name === 'UnrecoverableError', so a dead-worker render fails-and-refunds
 *    instead of re-billing. Raising lockDuration alone does NOT help — it only
 *    delays the crash-driven re-run, it never prevents it.
 */
export const videoWorkerOpts = {
  lockDuration: 20 * 60 * 1000,
  maxStalledCount: 0,
} as const;

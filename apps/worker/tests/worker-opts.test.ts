import { describe, it, expect } from 'vitest';
import { videoWorkerOpts } from '../src/worker-opts.js';

// The video render is the single most expensive job (Veo clips). A worker that
// crashes / OOMs / gets redeployed mid-render is NOT an app throw, so the
// processVideo non-retryable machinery can't catch it — BullMQ's stalled
// checker would otherwise re-queue the job and re-run processVideo from
// scratch, regenerating and RE-BILLING every clip.
//
// maxStalledCount:0 makes the FIRST stall fail the job (as an
// UnrecoverableError carrying "job stalled more than allowable limit") instead
// of silently re-running it. The worker's failed handler refunds on
// err.name === 'UnrecoverableError', so a dead-worker render fails-and-refunds
// rather than re-billing. lockDuration stays generous so a HEALTHY but slow
// render (lock auto-renewed by BullMQ) is never mistaken for a stall.
describe('videoWorkerOpts', () => {
  it('fails a stalled (crashed/killed) render instead of re-running it', () => {
    expect(videoWorkerOpts.maxStalledCount).toBe(0);
  });

  it('keeps a generous lock so a healthy long render is not flagged stalled', () => {
    // A real render can take several minutes; anything well above that is fine
    // because the lock auto-renews while the process is alive.
    expect(videoWorkerOpts.lockDuration).toBeGreaterThanOrEqual(10 * 60 * 1000);
  });
});

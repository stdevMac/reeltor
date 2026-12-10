import { describe, it, expect } from 'vitest';
import { veoTimeoutError } from '../src/veo';
import { RetryableError } from '@reeltor/storage-notify/retry';

// L39: a Veo poll-timeout on the FIRST clip used to throw a plain Error, which
// process-video.ts classifies as retryable (clipsDone still false) → BullMQ
// re-runs the job and POSTs a brand-new generation, double-billing a Veo job
// that may have completed (and billed) server-side. The timeout must be marked
// NON-retryable so the worker fails the job permanently instead of re-billing.
describe('veoTimeoutError (L39)', () => {
  it('is a plain Error, NOT a RetryableError', () => {
    const e = veoTimeoutError(480);
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(RetryableError);
  });

  it('carries an explicit retryable=false marker honored by process-video', () => {
    const e = veoTimeoutError(480);
    expect((e as { retryable?: boolean }).retryable).toBe(false);
  });

  it('reports the deadline in its message', () => {
    expect(veoTimeoutError(480).message).toMatch(/timeout after 480s/);
  });
});

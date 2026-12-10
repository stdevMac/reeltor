import { Sentry } from './instrumentation.js';

export interface JobFailureContext {
  /** BullMQ queue name — becomes a Sentry tag so failures group per queue. */
  queue: string;
  jobId?: string | null;
  /** Job-specific identifiers (videoId, importId, …) folded into Sentry extra. */
  data?: Record<string, unknown>;
}

type CaptureFn = (err: unknown, hint: { tags: Record<string, string>; extra: Record<string, unknown> }) => void;

/**
 * Report a BullMQ job failure to Sentry with enough context to debug it.
 *
 * Before this, the `failed` handlers only console.error'd, so async job
 * failures — including the prod video-assemble failure — never reached Sentry
 * and were undebuggable. When the error carries `ffmpegStderr` (attached by the
 * pipeline's decorateFfmpegError), the actual ffmpeg log is forwarded too.
 *
 * `capture` is injected for testing; it defaults to Sentry so call sites stay
 * one-liners. Captures are a no-op when Sentry has no DSN (dev/CI).
 */
export function reportJobFailure(
  err: Error,
  ctx: JobFailureContext,
  capture: CaptureFn = Sentry.captureException as unknown as CaptureFn,
): void {
  const ffmpegStderr = (err as { ffmpegStderr?: string }).ffmpegStderr;
  capture(err, {
    tags: { queue: ctx.queue },
    extra: {
      jobId: ctx.jobId ?? null,
      ...ctx.data,
      ...(ffmpegStderr ? { ffmpegStderr } : {}),
    },
  });
}

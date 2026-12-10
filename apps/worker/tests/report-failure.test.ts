import { describe, it, expect, vi } from 'vitest';
import { reportJobFailure } from '../src/report-failure';

describe('reportJobFailure', () => {
  it('captures the error with the queue tag and job context', () => {
    const capture = vi.fn();
    const err = new Error('boom');

    reportJobFailure(
      err,
      { queue: 'process-video', jobId: 'job-1', data: { videoId: 'v9' } },
      capture,
    );

    expect(capture).toHaveBeenCalledTimes(1);
    const [captured, hint] = capture.mock.calls[0]!;
    expect(captured).toBe(err);
    expect(hint.tags.queue).toBe('process-video');
    expect(hint.extra.jobId).toBe('job-1');
    expect(hint.extra.videoId).toBe('v9');
  });

  it('attaches ffmpeg stderr to Sentry extra when present on the error', () => {
    // This is the whole point: the assemble failure rejects with an error that
    // decorateFfmpegError tagged with .ffmpegStderr — it must reach Sentry.
    const capture = vi.fn();
    const err = Object.assign(new Error('assemble failed'), {
      ffmpegStderr: 'Unknown encoder libx264',
    });

    reportJobFailure(err, { queue: 'process-video', jobId: 'j' }, capture);

    const [, hint] = capture.mock.calls[0]!;
    expect(hint.extra.ffmpegStderr).toContain('Unknown encoder');
  });

  it('omits ffmpegStderr from extra for non-ffmpeg errors', () => {
    const capture = vi.fn();

    reportJobFailure(new Error('db down'), { queue: 'scrape-listing' }, capture);

    const [, hint] = capture.mock.calls[0]!;
    expect('ffmpegStderr' in hint.extra).toBe(false);
  });
});

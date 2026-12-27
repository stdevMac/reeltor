import { describe, expect, it, vi } from 'vitest';
import {
  VIDEO_TERMINAL_SETTLEMENT_JOB_OPTIONS,
  createVideoTerminalSettlementProcessor,
  enqueueVideoTerminalSettlement,
  persistVideoTerminalSettlementIntent,
  reconcileFailedProcessVideoJobs,
  reconcileFailedVideoTerminalSettlementJobs,
  resolveRetainedLegacyVideoAttemptToken,
} from '../src/video-terminal-settlement.js';

describe('video terminal settlement queue', () => {
  it('enqueues a stable retryable job for the terminal process-video event', async () => {
    const add = vi.fn().mockResolvedValue(undefined);

    await enqueueVideoTerminalSettlement(
      { add },
      {
        videoId: 'video-1',
        attemptToken: '5a69bb39-03c5-4752-9eb4-c6548d58f984',
        errorMessage: 'render failed',
        sourceJobId: 'process-video_video-1_retry-1',
      },
    );

    expect(add).toHaveBeenCalledWith(
      'settle',
      {
        videoId: 'video-1',
        attemptToken: '5a69bb39-03c5-4752-9eb4-c6548d58f984',
        errorMessage: 'render failed',
      },
      expect.objectContaining({
        jobId: 'video-terminal-settlement_process-video_video-1_retry-1',
        attempts: expect.any(Number),
        backoff: expect.objectContaining({ type: 'exponential' }),
      }),
    );
    expect(VIDEO_TERMINAL_SETTLEMENT_JOB_OPTIONS.attempts).toBeGreaterThan(1);
  });

  it('threads the exact attempt generation into terminal settlement', async () => {
    const settle = vi.fn().mockResolvedValue(undefined);
    const processor = createVideoTerminalSettlementProcessor(settle);
    const data = {
      videoId: 'video-1',
      attemptToken: 'c38d557a-5340-41e3-8135-ff3dcb3d018d',
      errorMessage: 'terminal',
    };

    await processor({ data });

    expect(settle).toHaveBeenCalledWith({
      videoId: data.videoId,
      attemptToken: data.attemptToken,
      error: expect.objectContaining({ message: 'terminal' }),
    });
  });

  it('recovers a failed callback intent write by reconciling the retained failed job after restart', async () => {
    const request = {
      videoId: 'video-1',
      attemptToken: '28a10923-3a67-418f-a5ad-830514b5b2e2',
      errorMessage: 'render failed',
      sourceJobId: 'process-video_video-1_28a10923',
    };
    const persist = vi
      .fn()
      .mockRejectedValueOnce(new Error('database temporarily unavailable'))
      .mockResolvedValue(undefined);

    await expect(
      persistVideoTerminalSettlementIntent(request, { persist }),
    ).rejects.toThrow('database temporarily unavailable');

    const queue = {
      getJobs: vi.fn().mockResolvedValue([
        {
          id: request.sourceJobId,
          data: {
            videoId: request.videoId,
            attemptToken: request.attemptToken,
          },
          failedReason: request.errorMessage,
        },
      ]),
    };
    const seen = new Set<string>();
    await reconcileFailedProcessVideoJobs(queue, { persist, seen });
    expect(await reconcileFailedProcessVideoJobs(queue, { persist, seen })).toBe(0);

    expect(persist).toHaveBeenCalledTimes(2);
    expect(persist).toHaveBeenLastCalledWith(request);
  });

  it('recovers a retained pre-token process-video failure from its immutable migration token', async () => {
    const legacyAttemptToken = '79a10923-3a67-418f-a5ad-830514b5b2e2';
    const persist = vi.fn().mockResolvedValue(undefined);
    const resolveLegacyAttemptToken = vi
      .fn()
      .mockResolvedValue(legacyAttemptToken);
    const queue = {
      getJobs: vi.fn().mockResolvedValue([
        {
          id: 'pre-token-process-video-1',
          data: { videoId: 'video-legacy' },
          failedReason: 'worker stalled before job.updateData',
        },
      ]),
    };

    await expect(
      reconcileFailedProcessVideoJobs(queue, {
        persist,
        resolveLegacyAttemptToken,
      }),
    ).resolves.toBe(1);

    expect(resolveLegacyAttemptToken).toHaveBeenCalledWith('video-legacy');
    expect(persist).toHaveBeenCalledWith({
      videoId: 'video-legacy',
      attemptToken: legacyAttemptToken,
      errorMessage: 'worker stalled before job.updateData',
      sourceJobId: 'pre-token-process-video-1',
    });
  });

  it('never attaches a retained pre-token process-video failure to a newer retry generation', async () => {
    const persist = vi.fn().mockResolvedValue(undefined);
    const resolveLegacyAttemptToken = vi.fn().mockResolvedValue(null);
    const queue = {
      getJobs: vi.fn().mockResolvedValue([
        {
          id: 'old-process-video-job',
          data: { videoId: 'video-retried' },
          failedReason: 'old generation failed',
        },
      ]),
    };

    await expect(
      reconcileFailedProcessVideoJobs(queue, {
        persist,
        resolveLegacyAttemptToken,
      }),
    ).resolves.toBe(0);

    expect(resolveLegacyAttemptToken).toHaveBeenCalledWith('video-retried');
    expect(persist).not.toHaveBeenCalled();
  });

  it('recovers a retained pre-token settlement job only through the immutable migration token', async () => {
    const legacyAttemptToken = '89a10923-3a67-418f-a5ad-830514b5b2e2';
    const persist = vi.fn().mockResolvedValue(undefined);
    const resolveLegacyAttemptToken = vi
      .fn()
      .mockResolvedValue(legacyAttemptToken);
    const failedJobId = 'legacy-video-terminal-settlement';
    const queue = {
      getJobs: vi.fn().mockResolvedValue([
        {
          id: failedJobId,
          data: {
            videoId: 'video-legacy-settlement',
            errorMessage: 'legacy settlement exhausted',
          },
        },
      ]),
    };

    await expect(
      reconcileFailedVideoTerminalSettlementJobs(queue, {
        persist,
        resolveLegacyAttemptToken,
      }),
    ).resolves.toBe(1);

    expect(persist).toHaveBeenCalledWith({
      videoId: 'video-legacy-settlement',
      attemptToken: legacyAttemptToken,
      errorMessage: 'legacy settlement exhausted',
      sourceJobId: expect.stringMatching(/^redrive_[0-9a-f]{32}$/),
    });
  });

  it('does not resolve legacy metadata when a retained job already carries its exact token', async () => {
    const persist = vi.fn().mockResolvedValue(undefined);
    const resolveLegacyAttemptToken = vi.fn().mockResolvedValue('wrong-token');
    const queue = {
      getJobs: vi.fn().mockResolvedValue([
        {
          id: 'tokened-process-video-job',
          data: {
            videoId: 'video-tokened',
            attemptToken: '00000000-0000-4000-8000-000000000001',
          },
          failedReason: 'current generation failed',
        },
      ]),
    };

    await expect(
      reconcileFailedProcessVideoJobs(queue, {
        persist,
        resolveLegacyAttemptToken,
      }),
    ).resolves.toBe(1);

    expect(resolveLegacyAttemptToken).not.toHaveBeenCalled();
    expect(persist).toHaveBeenCalledWith(
      expect.objectContaining({
        attemptToken: '00000000-0000-4000-8000-000000000001',
      }),
    );
  });

  it('default legacy resolver fails closed when the migration token is no longer current', async () => {
    const select = vi
      .fn()
      .mockResolvedValueOnce([
        {
          attemptToken: 'newer-retry-token',
          legacyAttemptToken: 'migration-token',
        },
      ])
      .mockResolvedValueOnce([
        {
          attemptToken: 'migration-token',
          legacyAttemptToken: 'migration-token',
        },
      ]);

    await expect(
      resolveRetainedLegacyVideoAttemptToken('video-retried', { load: select }),
    ).resolves.toBeNull();
    await expect(
      resolveRetainedLegacyVideoAttemptToken('video-legacy', { load: select }),
    ).resolves.toBe('migration-token');
  });

  it('durably re-drives settlement after all eight local attempts exhaust, then settles exactly once', async () => {
    const data = {
      videoId: 'video-8',
      attemptToken: 'a514ef35-56ee-4d47-b174-557094ce29cb',
      errorMessage: 'database unavailable',
    };
    const settle = vi
      .fn()
      .mockRejectedValueOnce(new Error('db down 1'))
      .mockRejectedValueOnce(new Error('db down 2'))
      .mockRejectedValueOnce(new Error('db down 3'))
      .mockRejectedValueOnce(new Error('db down 4'))
      .mockRejectedValueOnce(new Error('db down 5'))
      .mockRejectedValueOnce(new Error('db down 6'))
      .mockRejectedValueOnce(new Error('db down 7'))
      .mockRejectedValueOnce(new Error('db down 8'))
      .mockResolvedValue(undefined);
    const processor = createVideoTerminalSettlementProcessor(settle);

    for (let attempt = 0; attempt < 8; attempt++) {
      await expect(processor({ data })).rejects.toThrow(`db down ${attempt + 1}`);
    }

    const persist = vi.fn().mockResolvedValue(undefined);
    const failedJobId = 'video-terminal-settlement_process-video_video-8_attempt-1';
    const queue = {
      getJobs: vi.fn().mockResolvedValue([
        {
          id: failedJobId,
          data,
          failedReason: 'db down 8',
        },
      ]),
    };
    const seen = new Set<string>();
    expect(
      await reconcileFailedVideoTerminalSettlementJobs(queue, {
        persist,
        seen,
      }),
    ).toBe(1);
    expect(
      await reconcileFailedVideoTerminalSettlementJobs(queue, {
        persist,
        seen,
      }),
    ).toBe(0);
    expect(persist).toHaveBeenCalledWith(
      expect.objectContaining({
        videoId: data.videoId,
        attemptToken: data.attemptToken,
        errorMessage: 'db down 8',
        sourceJobId: expect.stringMatching(/^redrive_[0-9a-f]{32}$/),
      }),
    );

    // The durable re-drive creates a fresh BullMQ retry boundary. The handler
    // itself is CAS/idempotent, so a successful ninth execution settles once.
    await expect(processor({ data })).resolves.toBeUndefined();
    expect(settle).toHaveBeenCalledTimes(9);
  });

  it('filters consolidated media queue reconciliation to video.render jobs only', async () => {
    const persist = vi.fn().mockResolvedValue(undefined);
    const queue = {
      getJobs: vi.fn().mockResolvedValue([
        {
          id: 'settle-job-1',
          name: 'video.terminal-settlement',
          data: { videoId: 'video-1', attemptToken: 'tok-1' },
          failedReason: 'exhausted settlement',
        },
        {
          id: 'classify-job-1',
          name: 'photo.classify',
          data: { photoId: 'p-1', videoId: 'video-2', attemptToken: 'tok-2' },
          failedReason: 'vision error',
        },
        {
          id: 'render-job-1',
          name: 'video.render',
          data: { videoId: 'video-3', attemptToken: 'tok-3' },
          failedReason: 'ffmpeg failed',
        },
      ]),
    };

    const recovered = await reconcileFailedProcessVideoJobs(queue, { persist });
    expect(recovered).toBe(1);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledWith({
      videoId: 'video-3',
      attemptToken: 'tok-3',
      errorMessage: 'ffmpeg failed',
      sourceJobId: 'render-job-1',
    });
  });
});

describe('settlement redrive on the consolidated media queue', () => {
  it('redrives only settlement jobs, never failed renders or photo jobs', async () => {
    const persist = vi.fn().mockResolvedValue(undefined);
    const job = (id: string, name: string) => ({
      id,
      name,
      data: {
        videoId: `video-${id}`,
        attemptToken: '00000000-0000-4000-8000-000000000001',
        errorMessage: 'x',
      },
      failedReason: 'x',
    });
    const queue = {
      getJobs: vi
        .fn()
        .mockResolvedValue([
          job('1', 'process-video'),
          job('2', 'classify-photo'),
          job('3', 'settle'),
        ]),
    };
    await expect(
      reconcileFailedVideoTerminalSettlementJobs(queue, { persist }),
    ).resolves.toBe(1);
    expect(persist.mock.calls[0]![0]).toMatchObject({ videoId: 'video-3' });
  });
});

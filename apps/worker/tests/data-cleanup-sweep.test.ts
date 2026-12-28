import { describe, expect, it, vi } from 'vitest';
import type { DataCleanupJob } from '@reeltor/db';
import {
  defaultDataCleanupSweepDeps,
  isPermanentMissing,
  runDataCleanupSweep,
  type DataCleanupSweepDeps,
} from '../src/data-cleanup-sweep';

function makeJob(
  partial: Partial<DataCleanupJob> & Pick<DataCleanupJob, 'kind' | 'payload'>,
): DataCleanupJob {
  return {
    id: partial.id ?? `job_${Math.random().toString(36).slice(2)}`,
    userIdSnapshot: partial.userIdSnapshot ?? 'user-1',
    kind: partial.kind,
    payload: partial.payload,
    status: partial.status ?? 'running',
    attempts: partial.attempts ?? 1,
    availableAt: partial.availableAt ?? new Date(),
    lastError: partial.lastError ?? null,
    completedAt: partial.completedAt ?? null,
    createdAt: partial.createdAt ?? new Date(),
  };
}

function baseDeps(
  overrides: Partial<DataCleanupSweepDeps> = {},
): DataCleanupSweepDeps {
  return {
    claimCleanupJobs: async () => [],
    completeCleanupJob: async () => {},
    failCleanupJob: async () => {},
    deleteObjects: async () => ({ failed: [] }),
    findKeysInUse: async () => new Set(),
    findKeysBeingRendered: async () => new Set(),
    postponeKeys: async () => {},
    deleteProvider: async () => {},
    now: () => new Date('2026-07-10T16:00:00.000Z'),
    workerId: 'test-worker',
    limit: 10,
    ...overrides,
  };
}

describe('isPermanentMissing', () => {
  it('recognizes resource_missing, 404, and not-found shapes', () => {
    expect(isPermanentMissing({ code: 'resource_missing' })).toBe(true);
    expect(isPermanentMissing({ statusCode: 404 })).toBe(true);
    expect(isPermanentMissing({ status: 404 })).toBe(true);
    expect(isPermanentMissing(new Error('Resource not found'))).toBe(true);
    expect(isPermanentMissing(new Error('r2 503'))).toBe(false);
    expect(isPermanentMissing(null)).toBe(false);
  });
});

describe('runDataCleanupSweep', () => {
  it('treats retired legacy provider cleanup rows as safe no-ops and rejects unknown providers', async () => {
    await expect(
      defaultDataCleanupSweepDeps.deleteProvider({
        provider: 'streamable',
        shortcode: 'abc123',
      }),
    ).resolves.toBeUndefined();

    await expect(
      defaultDataCleanupSweepDeps.deleteProvider({
        provider: 'kapso',
        phoneNumberId: 'pn_1',
      }),
    ).resolves.toBeUndefined();

    await expect(
      defaultDataCleanupSweepDeps.deleteProvider({
        provider: 'unknown_vendor',
      }),
    ).rejects.toThrow(/unsupported provider_delete provider/);
  });

  it('erases a file a render still reads later, without using up retries', async () => {
    const deleteObjects = vi.fn(async () => ({ failed: [] }));
    const postponeKeys = vi.fn(async () => {});
    const fail = vi.fn(async () => {});
    const result = await runDataCleanupSweep(
      baseDeps({
        claimCleanupJobs: async () => [
          makeJob({ kind: 'r2_delete', payload: { keys: ['rendering.jpg', 'free.jpg'] } }),
        ],
        findKeysBeingRendered: async () => new Set(['rendering.jpg']),
        failCleanupJob: fail,
        deleteObjects,
        postponeKeys,
      }),
    );
    expect(result.succeeded).toBe(1);
    expect(fail).not.toHaveBeenCalled();
    expect(deleteObjects).toHaveBeenCalledWith(['free.jpg']);
    expect(postponeKeys).toHaveBeenCalledWith(
      'user-1',
      ['rendering.jpg'],
      new Date('2026-07-10T16:15:00.000Z'),
    );
  });

  it('claims jobs, runs r2/provider handlers, and completes each', async () => {
    const r2 = makeJob({
      id: 'j-r2',
      kind: 'r2_delete',
      payload: { keys: ['a.png', 'b.png'] },
    });
    const provider = makeJob({
      id: 'j-provider',
      kind: 'provider_delete',
      payload: { provider: 'kapso', phoneNumberId: 'pn_1' },
    });

    const deleteObjects = vi.fn(async () => ({ failed: [] }));
    const deleteProvider = vi.fn(async () => {});
    const complete = vi.fn(async () => {});
    const fail = vi.fn(async () => {});

    const result = await runDataCleanupSweep(
      baseDeps({
        claimCleanupJobs: async () => [r2, provider],
        completeCleanupJob: complete,
        failCleanupJob: fail,
        deleteObjects,
        deleteProvider,
      }),
    );

    expect(result).toEqual({
      claimed: 2,
      succeeded: 2,
      retried: 0,
      terminalFailed: 0,
    });
    expect(deleteObjects).toHaveBeenCalledWith(['a.png', 'b.png']);
    expect(deleteProvider).toHaveBeenCalledWith({
      provider: 'kapso',
      phoneNumberId: 'pn_1',
    });
    expect(complete).toHaveBeenCalledTimes(2);
    expect(fail).not.toHaveBeenCalled();
  });

  it('keeps an object that another listing still shows', async () => {
    const deleteObjects = vi.fn(async () => ({ failed: [] }));
    const result = await runDataCleanupSweep(
      baseDeps({
        claimCleanupJobs: async () => [
          makeJob({ kind: 'r2_delete', payload: { keys: ['shared.jpg', 'gone.jpg'] } }),
        ],
        findKeysInUse: async () => new Set(['shared.jpg']),
        deleteObjects,
      }),
    );
    expect(result.succeeded).toBe(1);
    expect(deleteObjects).toHaveBeenCalledWith(['gone.jpg']);
  });

  it('treats empty r2 key list and successful deletes as complete', async () => {
    const empty = makeJob({
      id: 'j-empty',
      kind: 'r2_delete',
      payload: { keys: [] },
    });
    const complete = vi.fn(async () => {});

    const result = await runDataCleanupSweep(
      baseDeps({
        claimCleanupJobs: async () => [empty],
        completeCleanupJob: complete,
        deleteObjects: async () => {
          throw new Error('should not be called for empty keys');
        },
      }),
    );
    expect(result.succeeded).toBe(1);
    expect(complete).toHaveBeenCalledWith('j-empty');
  });

  it('retries on transport failure (failCleanupJob) without completing', async () => {
    const job = makeJob({
      id: 'j-retry',
      kind: 'r2_delete',
      payload: { keys: ['k1'] },
      attempts: 2,
    });
    const complete = vi.fn(async () => {});
    const fail = vi.fn(async () => {});
    const onTerminal = vi.fn();

    const result = await runDataCleanupSweep(
      baseDeps({
        claimCleanupJobs: async () => [job],
        completeCleanupJob: complete,
        failCleanupJob: fail,
        deleteObjects: async () => ({ failed: ['k1'] }),
        onTerminalFailure: onTerminal,
      }),
    );

    expect(result.succeeded).toBe(0);
    expect(result.retried).toBe(1);
    expect(result.terminalFailed).toBe(0);
    expect(complete).not.toHaveBeenCalled();
    expect(fail).toHaveBeenCalledWith(
      'j-retry',
      expect.stringContaining('r2_delete failed'),
      expect.any(Date),
    );
    expect(onTerminal).not.toHaveBeenCalled();
  });

  it('emits terminal failure after max attempts', async () => {
    const job = makeJob({
      id: 'j-term',
      kind: 'provider_delete',
      payload: { provider: 'kapso', phoneNumberId: 'pn_x' },
      attempts: 8,
    });
    const complete = vi.fn(async () => {});
    const fail = vi.fn(async () => {});
    const onTerminal = vi.fn();

    const result = await runDataCleanupSweep(
      baseDeps({
        claimCleanupJobs: async () => [job],
        completeCleanupJob: complete,
        failCleanupJob: fail,
        deleteProvider: async () => {
          throw new Error('kapso 503');
        },
        onTerminalFailure: onTerminal,
      }),
    );

    expect(result.terminalFailed).toBe(1);
    expect(result.retried).toBe(0);
    expect(complete).not.toHaveBeenCalled();
    expect(fail).toHaveBeenCalledWith('j-term', 'kapso 503', expect.any(Date));
    expect(onTerminal).toHaveBeenCalledWith(job, 'kapso 503');
  });

  it('does nothing when no jobs are due', async () => {
    const result = await runDataCleanupSweep(baseDeps());
    expect(result).toEqual({
      claimed: 0,
      succeeded: 0,
      retried: 0,
      terminalFailed: 0,
    });
  });
});

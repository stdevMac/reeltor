/**
 * Durable post-erasure cleanup sweep.
 *
 * Claims pending data_cleanup_jobs (FOR UPDATE SKIP LOCKED), performs
 * object-storage / messaging-provider teardown, and marks each job succeeded or
 * requeues with exponential backoff.
 */
import {
  claimCleanupJobs,
  completeCleanupJob,
  failCleanupJob,
  MAX_CLEANUP_ATTEMPTS,
  type DataCleanupJob,
} from '@reeltor/db';
import { deleteObjects as r2DeleteObjects } from '@reeltor/storage-notify/r2';
import { reportJobFailure } from './report-failure.js';

export interface DataCleanupSweepDeps {
  claimCleanupJobs(args: {
    limit: number;
    workerId: string;
    now: Date;
  }): Promise<DataCleanupJob[]>;
  completeCleanupJob(id: string): Promise<void>;
  failCleanupJob(id: string, error: string, now: Date): Promise<void>;
  deleteObjects(
    keys: Array<string | null | undefined>,
  ): Promise<{ failed: string[] }>;
  deleteProvider(payload: Record<string, unknown>): Promise<void>;
  now(): Date;
  workerId: string;
  limit: number;
  onTerminalFailure?(job: DataCleanupJob, error: string): void;
}

export interface DataCleanupSweepResult {
  claimed: number;
  succeeded: number;
  retried: number;
  terminalFailed: number;
}

export async function runDataCleanupSweep(
  deps: DataCleanupSweepDeps,
): Promise<DataCleanupSweepResult> {
  const now = deps.now();
  const claimed = await deps.claimCleanupJobs({
    limit: deps.limit,
    workerId: deps.workerId,
    now,
  });

  let succeeded = 0;
  let retried = 0;
  let terminalFailed = 0;

  for (const job of claimed) {
    try {
      await processCleanupJob(job, deps);
      await deps.completeCleanupJob(job.id);
      succeeded += 1;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await deps.failCleanupJob(job.id, message, now);
      if (job.attempts >= MAX_CLEANUP_ATTEMPTS) {
        terminalFailed += 1;
        deps.onTerminalFailure?.(job, message);
        console.error('[data-cleanup-sweep] terminal failure', {
          jobId: job.id,
          kind: job.kind,
          userIdSnapshot: job.userIdSnapshot,
          attempts: job.attempts,
          error: message,
        });
      } else {
        retried += 1;
      }
    }
  }

  return {
    claimed: claimed.length,
    succeeded,
    retried,
    terminalFailed,
  };
}

async function processCleanupJob(
  job: DataCleanupJob,
  deps: DataCleanupSweepDeps,
): Promise<void> {
  switch (job.kind) {
    case 'r2_delete':
      await processR2Delete(job.payload, deps);
      return;
    case 'provider_delete':
      await deps.deleteProvider(job.payload);
      return;
    default:
      throw new Error(`unknown cleanup kind: ${String(job.kind)}`);
  }
}

async function processR2Delete(
  payload: Record<string, unknown>,
  deps: DataCleanupSweepDeps,
): Promise<void> {
  const keys = Array.isArray(payload.keys)
    ? payload.keys.filter(
        (k): k is string => typeof k === 'string' && k.length > 0,
      )
    : [];
  if (keys.length === 0) return;

  const { failed } = await deps.deleteObjects(keys);
  if (failed.length === 0) return;

  throw new Error(
    `r2_delete failed for ${failed.length} key(s): ${failed.slice(0, 5).join(', ')}`,
  );
}

export function isPermanentMissing(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as {
    code?: string;
    statusCode?: number;
    status?: number;
    message?: string;
  };
  if (e.code === 'resource_missing') return true;
  if (e.statusCode === 404 || e.status === 404) return true;
  if (typeof e.message === 'string') {
    const m = e.message.toLowerCase();
    if (m.includes('not found') || m.includes('404')) return true;
  }
  return false;
}

async function defaultDeleteProvider(
  payload: Record<string, unknown>,
): Promise<void> {
  const provider = payload.provider;
  if (provider == null || provider === 'streamable' || provider === 'kapso') {
    return;
  }
  throw new Error(`unsupported provider_delete provider: ${String(provider)}`);
}

export const defaultDataCleanupSweepDeps: DataCleanupSweepDeps = {
  claimCleanupJobs,
  completeCleanupJob,
  failCleanupJob,
  deleteObjects: r2DeleteObjects,
  deleteProvider: defaultDeleteProvider,
  now: () => new Date(),
  workerId: `worker-${process.pid}`,
  limit: 50,
  onTerminalFailure(job, error) {
    reportJobFailure(new Error(error), {
      queue: 'data-cleanup-sweep',
      jobId: job.id,
      data: {
        kind: job.kind,
        userIdSnapshot: job.userIdSnapshot,
        attempts: job.attempts,
      },
    });
  },
};

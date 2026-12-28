/**
 * Durable post-erasure cleanup sweep.
 *
 * Claims pending data_cleanup_jobs (FOR UPDATE SKIP LOCKED), performs
 * object-storage / messaging-provider teardown, and marks each job succeeded or
 * requeues with exponential backoff.
 */
import { inArray, or, sql } from 'drizzle-orm';
import {
  claimCleanupJobs,
  completeCleanupJob,
  db,
  enqueueCleanupJobs,
  failCleanupJob,
  listingPhotos,
  MAX_CLEANUP_ATTEMPTS,
  videos,
  type DataCleanupJob,
} from '@reeltor/db';
import { deleteObjects as r2DeleteObjects } from '@reeltor/storage-notify/r2';
import { reportJobFailure } from './report-failure.js';

const RENDER_RECHECK_MS = 15 * 60 * 1000;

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
  /** The subset of `keys` that a listing photo still points at. */
  findKeysInUse(keys: string[]): Promise<Set<string>>;
  /** The subset of `keys` that a queued or running render still has to read. */
  findKeysBeingRendered(keys: string[]): Promise<Set<string>>;
  /** Try these keys again later, in a new job. */
  postponeKeys(userIdSnapshot: string, keys: string[], until: Date): Promise<void>;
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
      await processR2Delete(job, deps);
      return;
    case 'provider_delete':
      await deps.deleteProvider(job.payload);
      return;
    default:
      throw new Error(`unknown cleanup kind: ${String(job.kind)}`);
  }
}

async function processR2Delete(
  { payload, userIdSnapshot }: DataCleanupJob,
  deps: DataCleanupSweepDeps,
): Promise<void> {
  const keys = Array.isArray(payload.keys)
    ? payload.keys.filter(
        (k): k is string => typeof k === 'string' && k.length > 0,
      )
    : [];
  if (keys.length === 0) return;

  // One import can fill several listings, so a deleted listing's photo may
  // still be on show in another. That listing queues the key when it goes.
  const inUse = await deps.findKeysInUse(keys);
  const unshown = keys.filter((key) => !inUse.has(key));
  if (unshown.length === 0) return;

  // A new job rather than a failed attempt: a long render queue must not use
  // up the retries and leave the file behind for good.
  const rendering = await deps.findKeysBeingRendered(unshown);
  if (rendering.size > 0) {
    await deps.postponeKeys(
      userIdSnapshot,
      [...rendering],
      new Date(deps.now().getTime() + RENDER_RECHECK_MS),
    );
  }
  const orphaned = unshown.filter((key) => !rendering.has(key));
  if (orphaned.length === 0) return;

  const { failed } = await deps.deleteObjects(orphaned);
  if (failed.length === 0) return;

  throw new Error(
    `r2_delete failed for ${failed.length} key(s): ${failed.slice(0, 5).join(', ')}`,
  );
}

export async function findListingPhotoKeysInUse(
  keys: string[],
): Promise<Set<string>> {
  // One array parameter: deleting a large account asks about more keys than a
  // query can have parameters.
  const wanted = sql`ANY(${sql.param(keys)}::text[])`;
  const rows = await db
    .select({
      r2Key: listingPhotos.r2Key,
      touchedUpR2Key: listingPhotos.touchedUpR2Key,
    })
    .from(listingPhotos)
    .where(
      or(
        sql`${listingPhotos.r2Key} = ${wanted}`,
        sql`${listingPhotos.touchedUpR2Key} = ${wanted}`,
      ),
    );
  return new Set(
    rows.flatMap((r) => [r.r2Key, r.touchedUpR2Key]).filter((k) => k !== null),
  );
}

export async function findRenderingKeys(keys: string[]): Promise<Set<string>> {
  const rows = await db
    .select({ sourcePhotos: videos.sourcePhotos })
    .from(videos)
    .where(inArray(videos.status, ['queued', 'processing']));
  const used = new Set(rows.flatMap((r) => r.sourcePhotos ?? []));
  return new Set(keys.filter((key) => used.has(key)));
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
  findKeysInUse: findListingPhotoKeysInUse,
  findKeysBeingRendered: findRenderingKeys,
  postponeKeys: (userIdSnapshot, keys, until) =>
    db.transaction((tx) =>
      enqueueCleanupJobs(tx, [
        { userIdSnapshot, kind: 'r2_delete', payload: { keys }, availableAt: until },
      ]),
    ),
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

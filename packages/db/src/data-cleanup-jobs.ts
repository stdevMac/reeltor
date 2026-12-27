/**
 * Durable post-erasure cleanup jobs.
 *
 * Account deletion commits database erasure and enqueues rows here in the same
 * transaction. A worker later claims jobs with FOR UPDATE SKIP LOCKED, performs
 * R2/Stripe/provider teardown, and records success or bounded retry failure.
 *
 * Rows intentionally do not FK to `users` so they survive user deletion.
 */
import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm';
import { db } from './client';
import {
  dataCleanupJobs,
  type DataCleanupJob,
} from './schema';

/** A Drizzle transaction handle — enqueue must run inside the erasure tx. */
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type CleanupKind = 'r2_delete' | 'provider_delete';
export type CleanupStatus = 'pending' | 'running' | 'succeeded' | 'failed';

/** Terminal after this many claim attempts (each claim increments `attempts`). */
export const MAX_CLEANUP_ATTEMPTS = 8;

/** Base delay for exponential backoff after a failed attempt (30s → 60s → …). */
export const CLEANUP_BACKOFF_BASE_MS = 30_000;

/** Cap so long-failed jobs still re-surface within an hour. */
export const CLEANUP_BACKOFF_MAX_MS = 60 * 60 * 1000;

/**
 * How long a claimed job may stay `running`. A worker that dies mid-sweep never
 * reports back, and without a lease the erased user's files would never be
 * deleted. While running, `availableAt` holds the lease deadline.
 */
export const CLEANUP_LEASE_MS = 15 * 60 * 1000;

export interface NewCleanupJob {
  userIdSnapshot: string;
  kind: CleanupKind;
  /** Provider identifiers and object keys only — never API secrets. */
  payload: Record<string, unknown>;
  availableAt?: Date;
  id?: string;
}

export type { DataCleanupJob };

/**
 * Delay before a failed job becomes claimable again.
 * `attempts` is the post-claim count (1 after first claim).
 */
export function cleanupBackoffMs(attempts: number): number {
  const exp = Math.max(0, attempts - 1);
  const raw = CLEANUP_BACKOFF_BASE_MS * 2 ** exp;
  return Math.min(raw, CLEANUP_BACKOFF_MAX_MS);
}

/**
 * Insert cleanup jobs on the caller's transaction (atomic with user erasure).
 * Empty `jobs` is a no-op.
 */
export async function enqueueCleanupJobs(
  tx: Tx,
  jobs: NewCleanupJob[],
): Promise<void> {
  if (jobs.length === 0) return;
  await tx.insert(dataCleanupJobs).values(
    jobs.map((job) => ({
      ...(job.id ? { id: job.id } : {}),
      userIdSnapshot: job.userIdSnapshot,
      kind: job.kind,
      payload: job.payload,
      status: 'pending' as const,
      attempts: 0,
      availableAt: job.availableAt ?? new Date(),
    })),
  );
}

/**
 * Atomically claim up to `limit` due jobs via FOR UPDATE SKIP LOCKED: pending
 * ones, and running ones whose lease ran out.
 * Each claim sets status=running, starts a lease and increments attempts.
 *
 * `workerId` is accepted for observability / future claimed_by storage; it is
 * not persisted on the row today.
 */
export async function claimCleanupJobs(args: {
  limit: number;
  workerId: string;
  now: Date;
}): Promise<DataCleanupJob[]> {
  void args.workerId;
  const limit = Math.max(0, Math.floor(args.limit));
  if (limit === 0) return [];

  return db.transaction(async (tx) => {
    const candidates = await tx
      .select({ id: dataCleanupJobs.id })
      .from(dataCleanupJobs)
      .where(
        and(
          inArray(dataCleanupJobs.status, ['pending', 'running']),
          lte(dataCleanupJobs.availableAt, args.now),
        ),
      )
      .orderBy(asc(dataCleanupJobs.availableAt), asc(dataCleanupJobs.createdAt))
      .limit(limit)
      .for('update', { skipLocked: true });

    if (candidates.length === 0) return [];

    const ids = candidates.map((row) => row.id);
    return tx
      .update(dataCleanupJobs)
      .set({
        status: 'running',
        availableAt: new Date(args.now.getTime() + CLEANUP_LEASE_MS),
        attempts: sql`${dataCleanupJobs.attempts} + 1`,
      })
      .where(inArray(dataCleanupJobs.id, ids))
      .returning();
  });
}

/** Mark a running job as successfully completed. */
export async function completeCleanupJob(id: string): Promise<void> {
  const completedAt = new Date();
  await db
    .update(dataCleanupJobs)
    .set({
      status: 'succeeded',
      completedAt,
      lastError: null,
    })
    .where(
      and(eq(dataCleanupJobs.id, id), eq(dataCleanupJobs.status, 'running')),
    );
}

/**
 * Record a failed attempt. Re-queues with exponential `availableAt` until
 * `MAX_CLEANUP_ATTEMPTS`, then marks terminal `failed`.
 */
export async function failCleanupJob(
  id: string,
  error: string,
  now: Date,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(dataCleanupJobs)
      .where(eq(dataCleanupJobs.id, id))
      .for('update');
    if (!job || job.status !== 'running') return;

    if (job.attempts >= MAX_CLEANUP_ATTEMPTS) {
      await tx
        .update(dataCleanupJobs)
        .set({
          status: 'failed',
          lastError: error,
          completedAt: now,
        })
        .where(eq(dataCleanupJobs.id, id));
      return;
    }

    await tx
      .update(dataCleanupJobs)
      .set({
        status: 'pending',
        lastError: error,
        availableAt: new Date(now.getTime() + cleanupBackoffMs(job.attempts)),
        completedAt: null,
      })
      .where(eq(dataCleanupJobs.id, id));
  });
}

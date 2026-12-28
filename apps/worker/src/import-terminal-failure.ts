/**
 * Terminal-failure handling for download-import-photos + scrape-listing jobs.
 *
 * Called from worker.on('failed') once BullMQ has exhausted attempts OR the
 * error is UnrecoverableError (stalls, non-retryable). Keeps status + notify
 * logic out of index.ts so it can be unit/integration tested — mirrors
 * video-terminal-failure.ts.
 */
import { and, eq, sql } from 'drizzle-orm';
import {
  db,
  listingImports,
  lockWorkspaceTransition,
  organizations,
  users,
} from '@reeltor/db';
import { classifyScrapeFailure } from '@reeltor/scrapers';
import {
  durableJobScopeMatches,
  durableJobScopePredicate,
  reconcileDurableJobScope,
  type DurableJobScope,
} from './durable-job-scope.js';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type ImportTerminalFailureDeps = {
  notifyImportFailed: (opts: {
    to: string;
    locale?: string | null;
    sourceUrl?: string | null;
  }) => Promise<unknown>;
};

const defaultDeps: ImportTerminalFailureDeps = {
  notifyImportFailed: async (opts) => {
    const { notifyImportFailed } = await import('@reeltor/storage-notify/notify');
    return notifyImportFailed(opts);
  },
};

async function resolveAuthoritativeImportScope(
  tx: Tx,
  importId: string,
  queuedScope: DurableJobScope,
): Promise<DurableJobScope | null> {
  const [row] = await tx
    .select({ userId: listingImports.userId, orgId: listingImports.orgId })
    .from(listingImports)
    .where(eq(listingImports.id, importId))
    .limit(1);
  if (!row) return null;

  let teamOwnerUserId: string | null = null;
  if (!durableJobScopeMatches(row, queuedScope) && row.orgId !== null) {
    const [organization] = await tx
      .select({ ownerUserId: organizations.ownerUserId })
      .from(organizations)
      .where(eq(organizations.id, row.orgId))
      .limit(1);
    teamOwnerUserId = organization?.ownerUserId ?? null;
  }
  return reconcileDurableJobScope(row, queuedScope, teamOwnerUserId);
}

/**
 * Same gate as the video worker: exhausted attempts OR UnrecoverableError.
 * Stall-killed jobs (maxStalledCount:0) surface with attemptsMade < attempts
 * and err.name === 'UnrecoverableError', so attempt-count alone misses them.
 */
export function isTerminalJobFailure(
  job: { attemptsMade: number; opts: { attempts?: number } },
  err: { name?: string },
): boolean {
  return (
    job.attemptsMade >= (job.opts.attempts ?? 1) ||
    err.name === 'UnrecoverableError'
  );
}

/**
 * Photo download terminal path: mark payload.photoStatus='failed' and email
 * the owner (PIPE-11). Stall path never ran processImportPhotos' final persist.
 */
export async function handlePhotoTerminalFailure(
  importId: string,
  scope: DurableJobScope,
  err: Error,
  deps: Partial<ImportTerminalFailureDeps> = {},
): Promise<void> {
  const { notifyImportFailed } = { ...defaultDeps, ...deps };

  let claimed: { userId: string; orgId: string | null } | undefined;
  try {
    claimed = await db.transaction(async (tx) => {
      await lockWorkspaceTransition(tx, scope.userId);
      const effectiveScope = await resolveAuthoritativeImportScope(
        tx,
        importId,
        scope,
      );
      if (!effectiveScope) return undefined;
      const [settled] = await tx
        .update(listingImports)
        .set({
          payload: sql`jsonb_set(${listingImports.payload}, '{photoStatus}', '"failed"'::jsonb, true)`,
        })
        .where(
          and(
            eq(listingImports.id, importId),
            durableJobScopePredicate(listingImports, effectiveScope),
            sql`COALESCE(${listingImports.payload}->>'photoStatus', 'pending') IN ('pending', 'downloading')`,
          ),
        )
        .returning({
          userId: listingImports.userId,
          orgId: listingImports.orgId,
        });
      return settled;
    });
  } catch (dbErr) {
    console.error('[import-photos] failed to mark photoStatus=failed', dbErr);
  }

  if (!claimed) return;

  try {
    const [owner] = await db
      .select({ email: users.email, locale: users.locale })
      .from(users)
      .where(eq(users.id, claimed.userId))
      .limit(1);
    if (owner?.email) {
      await notifyImportFailed({
        to: owner.email,
        locale: owner.locale,
      });
    }
  } catch (mailErr) {
    console.error('[import-photos] notifyImportFailed failed', mailErr);
  }
}

/**
 * Scrape terminal path: retries are exhausted (or the job stalled), so mark the
 * still-pending import failed and email once. Settled rows are a no-op.
 */
export async function handleScrapeTerminalFailure(
  importId: string,
  scope: DurableJobScope,
  err: Error,
  opts: {
    sourceUrl?: string | null;
  } & Partial<ImportTerminalFailureDeps> = {},
): Promise<void> {
  const { sourceUrl, ...depOverrides } = opts;
  const { notifyImportFailed } = { ...defaultDeps, ...depOverrides };

  const claimed = await db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, scope.userId);
    const effectiveScope = await resolveAuthoritativeImportScope(
      tx,
      importId,
      scope,
    );
    if (!effectiveScope) return undefined;
    const [settled] = await tx
      .update(listingImports)
      .set({
        status: 'failed',
        error: err.message,
        payload: sql`${listingImports.payload} || ${JSON.stringify({
          failureCode: classifyScrapeFailure(err.message),
        })}::jsonb`,
      })
      .where(
        and(
          eq(listingImports.id, importId),
          durableJobScopePredicate(listingImports, effectiveScope),
          eq(listingImports.status, 'pending'),
        ),
      )
      .returning({
        sourceUrl: listingImports.sourceUrl,
        userId: listingImports.userId,
      });
    return settled;
  });
  if (!claimed) return;

  try {
    const [owner] = await db
      .select({ email: users.email, locale: users.locale })
      .from(users)
      .where(eq(users.id, claimed.userId))
      .limit(1);
    if (owner?.email) {
      await notifyImportFailed({
        to: owner.email,
        locale: owner.locale,
        sourceUrl: sourceUrl ?? claimed.sourceUrl,
      });
    }
  } catch (mailErr) {
    console.error('[scrape-listing] notifyImportFailed failed', mailErr);
  }
}

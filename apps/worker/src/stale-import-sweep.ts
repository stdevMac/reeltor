/**
 * Reap listing_imports stuck with no BullMQ failed event.
 *
 * Even with the photo/scrape terminal gate (import-terminal-failure.ts), an
 * import can strand if the process dies between queue states — no failed handler
 * fires. Two strand shapes exist and the status column only ever holds
 * pending/succeeded/failed (never 'downloading' — that lives in
 * payload.photoStatus):
 *
 *   1. Scrape phase: status='pending' and no live job left to settle it. A
 *      large bulk import can wait in the queue for longer than the TTL, so age
 *      alone is not proof: hasLiveScrapeJob is asked first.
 *   2. Photo phase: status='succeeded' + payload.photoStatus='downloading'. The
 *      scrape succeeded and the photo worker was hard-killed with NO failed
 *      event, so photoStatus never advances to done/failed.
 *
 * Every 15 min, reap rows older than the TTL:
 *   - pending → status='failed' (email once).
 *   - succeeded + photoStatus='downloading' → payload.photoStatus='failed'
 *     (email once), mirroring handlePhotoTerminalFailure exactly (status stays
 *     'succeeded'; only the photo phase is marked failed).
 *
 * Both reaps use a claim-style UPDATE…WHERE <still stranded> RETURNING so a
 * concurrent photo terminal-failure handler and this reaper can never both
 * notify — whoever flips the row first wins, and re-runs are idempotent.
 */
import { and, eq, lt, sql } from 'drizzle-orm';
import { db, listingImports, users } from '@reeltor/db';

const DEFAULT_OLDER_THAN_MINUTES = 30;
const STALE_ERROR = 'import stalled (reaped by stale-import sweep)';

export type StaleImportSweepDeps = {
  olderThanMinutes?: number;
  now?: Date;
  limit?: number;
  /** True while a queued, retrying or running job can still settle the import. */
  hasLiveScrapeJob: (importId: string) => Promise<boolean>;
  notifyImportFailed?: (opts: {
    to: string;
    locale?: string | null;
    sourceUrl?: string | null;
    }) => Promise<unknown>;
};

export type StaleImportSweepResult = {
  reaped: number;
};

async function defaultNotify(opts: {
  to: string;
  locale?: string | null;
  sourceUrl?: string | null;
}): Promise<unknown> {
  const { notifyImportFailed } = await import('@reeltor/storage-notify/notify');
  return notifyImportFailed(opts);
}

type ClaimedRow = { id: string; userId: string; sourceUrl: string };

/**
 * Claim stale imports (still non-terminal + older than TTL) then notify each
 * owner once. Mirrors reclaimStalePendingCreditOperations: the claim UPDATE
 * re-asserts the stranded predicate in its WHERE, so a concurrent worker /
 * re-run / photo terminal-failure handler that already advanced the row falls
 * out of the filter and never double-notifies.
 */
export async function runStaleImportSweep(
  deps: StaleImportSweepDeps,
): Promise<StaleImportSweepResult> {
  const olderThanMinutes = deps.olderThanMinutes ?? DEFAULT_OLDER_THAN_MINUTES;
  const now = deps.now ?? new Date();
  const limit = deps.limit ?? 100;
  const notifyImportFailed = deps.notifyImportFailed ?? defaultNotify;
  const cutoff = new Date(now.getTime() - olderThanMinutes * 60_000);

  const claimed: ClaimedRow[] = [];

  // --- Scrape phase: status='pending' aged on created_at ------------------
  const pendingCandidates = await db
    .select({
      id: listingImports.id,
      userId: listingImports.userId,
      sourceUrl: listingImports.sourceUrl,
    })
    .from(listingImports)
    .where(
      and(
        eq(listingImports.status, 'pending'),
        lt(listingImports.createdAt, cutoff),
      ),
    )
    .orderBy(listingImports.createdAt)
    .limit(limit);

  for (const row of pendingCandidates) {
    if (await deps.hasLiveScrapeJob(row.id)) continue;
    const [updated] = await db
      .update(listingImports)
      .set({ status: 'failed', error: STALE_ERROR })
      .where(
        and(
          eq(listingImports.id, row.id),
          eq(listingImports.status, 'pending'),
        ),
      )
      .returning({
        id: listingImports.id,
        userId: listingImports.userId,
        sourceUrl: listingImports.sourceUrl,
      });
    if (updated) claimed.push(updated);
  }

  // --- Photo phase: status='succeeded' + photoStatus='downloading' --------
  // Aged on GREATEST(photoPhaseStartedAt, created_at): created_at can predate
  // the photo phase by a long time (slow scrape / retry) and alone would
  // false-positive a fresh download; photoPhaseStartedAt is absent on rows
  // whose photo phase started before that field existed, so fall back to
  // created_at. Both stored as ISO strings / timestamptz → compare as timestamptz.
  const cutoffIso = cutoff.toISOString();
  const photoPhaseAge = sql`greatest(
    coalesce((${listingImports.payload} ->> 'photoPhaseStartedAt')::timestamptz, ${listingImports.createdAt}),
    ${listingImports.createdAt}
  )`;
  const photoStranded = and(
    eq(listingImports.status, 'succeeded'),
    sql`${listingImports.payload} ->> 'photoStatus' = 'downloading'`,
  );

  const photoCandidates = await db
    .select({
      id: listingImports.id,
      userId: listingImports.userId,
      sourceUrl: listingImports.sourceUrl,
    })
    .from(listingImports)
    .where(and(photoStranded, lt(photoPhaseAge, sql`${cutoffIso}::timestamptz`)))
    .limit(limit);

  for (const row of photoCandidates) {
    // jsonb merge so only photoStatus flips to 'failed' — mirrors
    // handlePhotoTerminalFailure's { ...payload, photoStatus: 'failed' }.
    const [updated] = await db
      .update(listingImports)
      .set({
        payload: sql`${listingImports.payload} || '{"photoStatus":"failed"}'::jsonb`,
      })
      .where(and(eq(listingImports.id, row.id), photoStranded))
      .returning({
        id: listingImports.id,
        userId: listingImports.userId,
        sourceUrl: listingImports.sourceUrl,
      });
    if (updated) claimed.push(updated);
  }

  for (const row of claimed) {
    try {
      const [owner] = await db
        .select({ email: users.email, locale: users.locale })
        .from(users)
        .where(eq(users.id, row.userId))
        .limit(1);
      if (owner?.email) {
        await notifyImportFailed({
          to: owner.email,
          locale: owner.locale,
          sourceUrl: row.sourceUrl,
        });
      }
    } catch (mailErr) {
      console.error(
        '[stale-import-sweep] notifyImportFailed failed',
        { importId: row.id },
        mailErr,
      );
    }
  }

  return { reaped: claimed.length };
}

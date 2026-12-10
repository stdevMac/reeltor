import { and, eq, inArray, isNull, ne, sql, type SQL } from 'drizzle-orm';
import {
  db,
  listings,
  lockWorkspaceTransition,
  resolveWorkspaceScope,
  type Listing,
  type WorkspaceScope,
} from '@reeltor/db';
import { env } from '@/env';

const ACTIVE_LISTING_STATUSES = ['active', 'pending', 'held'] as const;

export const LISTING_CAP_LOCK_NAMESPACE = 0x4c434150;

type ListingStatus = Listing['status'];
type Executor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

export type ListingCapDecision =
  | { allowed: true }
  | { allowed: false; cap: number; used: number };

export type ListingCapSettlement =
  | { demoted: false }
  | { demoted: true; cap: number; used: number };

export function isActiveListingStatus(status: string): boolean {
  return (ACTIVE_LISTING_STATUSES as readonly string[]).includes(status);
}

function resolveMaxActiveListings(): number | null {
  const raw = process.env.MAX_ACTIVE_LISTINGS?.trim();
  if (raw) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return env.MAX_ACTIVE_LISTINGS ?? null;
}

/**
 * Pure cap decision. Self-hosted instances are unlimited unless
 * MAX_ACTIVE_LISTINGS is configured in env.
 */
export function listingCapDecision(
  used: number,
  status: string,
  cap: number | null = resolveMaxActiveListings(),
): ListingCapDecision {
  if (!isActiveListingStatus(status) || cap === null) return { allowed: true };
  return used >= cap ? { allowed: false, cap, used } : { allowed: true };
}

function workspaceListingPredicate(scope: WorkspaceScope): SQL {
  return scope.kind === 'personal'
    ? and(eq(listings.userId, scope.userId), isNull(listings.orgId))!
    : eq(listings.orgId, scope.orgId);
}

function workspaceLockSubject(scope: WorkspaceScope): string {
  return scope.kind === 'personal' ? scope.userId : scope.orgId;
}

async function countActiveListingsInScope(
  executor: Executor,
  scope: WorkspaceScope,
  excludeListingId?: string,
): Promise<number> {
  const [row] = await executor
    .select({ value: sql<number>`count(*)::int` })
    .from(listings)
    .where(
      and(
        workspaceListingPredicate(scope),
        inArray(listings.status, [...ACTIVE_LISTING_STATUSES]),
        ...(excludeListingId ? [ne(listings.id, excludeListingId)] : []),
      ),
    );
  return row?.value ?? 0;
}

export async function countActiveListings(userId: string): Promise<number> {
  const scope = await resolveWorkspaceScope(userId);
  return countActiveListingsInScope(db, scope);
}

export async function settleActiveListingSlot(input: {
  userId: string;
  listingId: string;
  fallbackStatus: ListingStatus;
  cap?: number | null;
}): Promise<ListingCapSettlement> {
  if (isActiveListingStatus(input.fallbackStatus)) {
    throw new Error(
      `listing cap fallback status must not occupy a slot: ${input.fallbackStatus}`,
    );
  }
  const cap =
    input.cap !== undefined ? input.cap : resolveMaxActiveListings();
  if (cap === null) return { demoted: false };

  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, input.userId);
    const scope = await resolveWorkspaceScope(input.userId, tx);
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(${LISTING_CAP_LOCK_NAMESPACE}, hashtext(${workspaceLockSubject(scope)}))`,
    );

    const [row] = await tx
      .select({ status: listings.status })
      .from(listings)
      .where(
        and(
          workspaceListingPredicate(scope),
          eq(listings.id, input.listingId),
        ),
      )
      .limit(1);
    if (!row || !isActiveListingStatus(row.status)) return { demoted: false };

    const used = await countActiveListingsInScope(tx, scope, input.listingId);
    if (used < cap) return { demoted: false };

    await tx
      .update(listings)
      .set({ status: input.fallbackStatus, updatedAt: new Date() })
      .where(
        and(
          workspaceListingPredicate(scope),
          eq(listings.id, input.listingId),
        ),
      );
    return { demoted: true, cap, used };
  });
}

import { randomBytes } from 'node:crypto';
import { and, eq, gt, gte, inArray, lt, or, sql, type SQL } from 'drizzle-orm';
import {
  actorRecordPredicate,
  conversations,
  db,
  listings,
  lockBuyers,
  lockUsers,
  lockWorkspaceTransition,
  resolveWorkspaceScope,
  viewings,
  workspaceOrgId,
  type WorkspaceScope,
  type WorkspaceScopeExecutor,
  type JobOutboxTransaction,
} from '@reeltor/db';

type ViewingRow = typeof viewings.$inferSelect;
type ViewingSource = ViewingRow['source'];

export interface RequestViewingInput {
  userId: string;
  listingId: string | null;
  conversationId: string | null;
  buyerJid: string | null;
  buyerName: string | null;
  buyerWhatsappE164: string | null;
  startAt: Date;
  endAt: Date;
  source: ViewingSource;
  holdExpiryHours: number;
  notes?: string | null;
  /**
   * L33: minimum travel buffer (minutes) the agent needs between viewings. The
   * DB EXCLUDE constraint only blocks raw OVERLAP, so two back-to-back viewings
   * (or any pair within bufferMin of each other) would both be accepted and
   * leave the agent zero gap. We pre-check the new interval EXPANDED by
   * bufferMin on each side against the agent's existing pending/confirmed
   * viewings. Defaults to 0 (no buffer) for callers that don't pass it.
   */
  bufferMin?: number;
  /**
   * Persist a notification/audit intent in the SAME transaction as the hold.
   * Throwing rolls the hold back, closing the commit-then-publish crash window.
   */
  onCreated?: (
    viewing: ViewingRow,
    executor: JobOutboxTransaction,
  ) => Promise<void>;
}

export type RequestViewingResult =
  | { ok: true; viewing: ViewingRow }
  | { ok: false; reason: 'slot_taken' | 'agent_holds_full' | 'buyer_holds_full' };

// Postgres SQLSTATE for exclusion_violation.
const EXCLUSION_VIOLATION = '23P01';

/**
 * M8: max concurrent future PENDING holds one buyer may hold against a single
 * agent. A genuine buyer needs 1 (maybe a tentative + a backup); more is a
 * flood / buggy-retry signature. Kept small so a buyer can never tie up a
 * meaningful slice of an agent's bookable calendar with un-confirmable holds.
 */
export const MAX_BUYER_PENDING_HOLDS = 2;

/**
 * SEC-02: global cap on concurrent future PENDING holds across ALL buyers for
 * one agent. Without this, rotating buyer identities (Turnstile automation +
 * fresh E.164s) can fill the whole bookable horizon via the per-buyer cap
 * alone (~30 holds/agent/hr rate-limit still allows calendar exhaustion).
 */
export const MAX_AGENT_PENDING_HOLDS = 20;

// Drizzle ≥0.44 wraps driver errors in DrizzleQueryError, so the SQLSTATE
// lives on err.cause (PostgresError) — walk the cause chain to find it.
function isExclusionViolation(err: unknown): boolean {
  for (
    let e = err;
    typeof e === 'object' && e !== null;
    e = (e as { cause?: unknown }).cause
  ) {
    if ((e as { code?: string }).code === EXCLUSION_VIOLATION) return true;
  }
  return false;
}

// Stable 32-bit namespace for the per-agent advisory lock used to serialize the
// buffer pre-check + insert (so two concurrent bookers can't both pass the
// buffer check and double-write within the buffer window). Distinct from any
// other advisory-lock namespace in the codebase.
const VIEWING_BOOK_LOCK_NS = 0x7669_6577; // 'view'

let beforeViewingInsertForTests: (() => Promise<void>) | null = null;

export function __setBeforeViewingInsertForTests(
  hook: (() => Promise<void>) | null,
): void {
  beforeViewingInsertForTests = hook;
}

export async function requestViewing(
  input: RequestViewingInput,
): Promise<RequestViewingResult> {
  // A human agent has one calendar across Personal and Team workspaces. This
  // matches the database exclusion constraint and computeOpenSlots; orgId is
  // still stamped from the authoritative listing/conversation parent.
  const viewingScope = eq(viewings.userId, input.userId);
  // A hold that outlived the visit could still be approved after it.
  const holdExpiresAt = new Date(
    Math.min(
      Date.now() + input.holdExpiryHours * 60 * 60 * 1000,
      input.startAt.getTime(),
    ),
  );
  const bufferMin = Math.max(0, input.bufferMin ?? 0);
  const bufferMs = bufferMin * 60_000;
  try {
    const viewing = await db.transaction(async (tx) => {
      await lockWorkspaceTransition(tx, input.userId);

      const [listingScope, conversationScope] = await Promise.all([
        input.listingId
          ? tx
              .select({ userId: listings.userId, orgId: listings.orgId })
              .from(listings)
              .where(eq(listings.id, input.listingId))
              .limit(1)
          : Promise.resolve([]),
        input.conversationId
          ? tx
              .select({
                userId: conversations.userId,
                orgId: conversations.orgId,
              })
              .from(conversations)
              .where(eq(conversations.id, input.conversationId))
              .limit(1)
          : Promise.resolve([]),
      ]);
      const parent = listingScope[0] ?? conversationScope[0];
      if (input.listingId && !listingScope[0]) {
        throw new Error('listing not found');
      }
      if (input.conversationId && !conversationScope[0]) {
        throw new Error('conversation not found');
      }
      if (parent && parent.userId !== input.userId) {
        throw new Error('parent not owned by agent');
      }
      if (
        listingScope[0] &&
        conversationScope[0] &&
        // In a team the thread may belong to a teammate of the listing's agent.
        (listingScope[0].orgId !== conversationScope[0].orgId ||
          (listingScope[0].orgId === null &&
            listingScope[0].userId !== conversationScope[0].userId))
      ) {
        throw new Error('viewing parents have different workspace scopes');
      }
      const orgId = parent
        ? parent.orgId
        : workspaceOrgId(await resolveWorkspaceScope(input.userId, tx));

      await lockBuyers(tx, { orgId, userId: input.userId });
      // The visit and the buyer's lead can belong to two agents.
      const [thread] = input.conversationId
        ? await tx
            .select({ userId: conversations.userId })
            .from(conversations)
            .where(eq(conversations.id, input.conversationId))
        : [];

      // L33: serialize per-agent so the buffer pre-check below sees a committed
      // view and a concurrent booker can't slip a within-buffer hold past it.
      // The advisory lock is transaction-scoped (released on commit/rollback).
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(${VIEWING_BOOK_LOCK_NS}, hashtext(${input.userId})::int)`,
      );
      await lockUsers(tx, [input.userId, thread?.userId ?? input.userId]);

      // SEC-02: global pending-hold ceiling (any buyer) under the same lock so
      // concurrent bookers can't all pass a pre-check and overshoot.
      const now = new Date();
      const agentHolds = await tx
        .select({ id: viewings.id })
        .from(viewings)
        .where(
          and(
            viewingScope,
            eq(viewings.status, 'pending'),
            gte(viewings.endAt, now),
          ),
        );
      if (agentHolds.length >= MAX_AGENT_PENDING_HOLDS) {
        return { kind: 'agent_holds_full' as const };
      }

      // Per-buyer ceiling under the same lock (closes TOCTOU on the public
      // pre-check and covers WA / listing-chat paths that never pre-checked).
      const buyerIdentity = [
        input.buyerWhatsappE164
          ? eq(viewings.buyerWhatsappE164, input.buyerWhatsappE164)
          : null,
        input.conversationId
          ? eq(viewings.conversationId, input.conversationId)
          : null,
        input.buyerJid ? eq(viewings.buyerJid, input.buyerJid) : null,
      ].filter((c): c is NonNullable<typeof c> => c !== null);
      if (buyerIdentity.length > 0) {
        const buyerHolds = await tx
          .select({ id: viewings.id })
          .from(viewings)
          .where(
            and(
              viewingScope,
              eq(viewings.status, 'pending'),
              gte(viewings.endAt, now),
              buyerIdentity.length === 1
                ? buyerIdentity[0]
                : or(...buyerIdentity),
            ),
          );
        if (buyerHolds.length >= MAX_BUYER_PENDING_HOLDS) {
          return { kind: 'buyer_holds_full' as const };
        }
      }

      // Expand the requested interval by bufferMin on each side and reject if
      // any existing pending/confirmed viewing for this agent overlaps it. Two
      // intervals [aStart,aEnd) and [bStart,bEnd) overlap iff aStart < bEnd AND
      // bStart < aEnd; here `a` is the buffered request. At bufferMin=0 this is
      // the raw overlap check — a defensive, schema-independent backstop to the
      // DB EXCLUDE constraint (which db:push-bootstrapped DBs lack), so
      // double-booking is rejected even where the constraint is absent.
      const aStart = new Date(input.startAt.getTime() - bufferMs);
      const aEnd = new Date(input.endAt.getTime() + bufferMs);
      const clash = await tx
        .select({ id: viewings.id })
        .from(viewings)
        .where(
          and(
            viewingScope,
            inArray(viewings.status, ['pending', 'confirmed']),
            lt(viewings.startAt, aEnd),
            gt(viewings.endAt, aStart),
          ),
        )
        .limit(1);
      if (clash.length > 0) return { kind: 'slot_taken' as const };

      await beforeViewingInsertForTests?.();
      const rows = await tx
        .insert(viewings)
        .values({
          userId: input.userId,
          listingId: input.listingId,
          conversationId: input.conversationId,
          orgId,
          buyerJid: input.buyerJid,
          buyerName: input.buyerName,
          buyerWhatsappE164: input.buyerWhatsappE164,
          startAt: input.startAt,
          endAt: input.endAt,
          status: 'pending',
          source: input.source,
          holdExpiresAt,
          notes: input.notes ?? null,
          buyerToken: randomBytes(16).toString('hex'),
        })
        .returning();
      const created = rows[0];
      if (!created) throw new Error('viewing insert returned no row');
      await input.onCreated?.(created, tx);
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      return { kind: 'ok' as const, viewing: created };
    });
    if (viewing.kind === 'agent_holds_full')
      return { ok: false, reason: 'agent_holds_full' };
    if (viewing.kind === 'buyer_holds_full')
      return { ok: false, reason: 'buyer_holds_full' };
    if (viewing.kind === 'slot_taken')
      return { ok: false, reason: 'slot_taken' };
    return { ok: true, viewing: viewing.viewing };
  } catch (err: unknown) {
    if (isExclusionViolation(err)) {
      return { ok: false, reason: 'slot_taken' };
    }
    throw err;
  }
}

/**
 * M8: count a buyer's CURRENT future pending holds for one agent. Each pending
 * hold removes its slot from computeOpenSlots for the whole hold window, so an
 * unbounded number of simultaneous holds from one buyer lets a single visitor
 * (or a buggy retrying client) drain an agent's bookable calendar. The public
 * booking route consults this before requestViewing to cap concurrent holds.
 *
 * Matches on EITHER the buyer's WhatsApp E.164 or their conversationId — a
 * buyer is the same person across both, and the public flow always has at least
 * the E.164. Only `pending` (not yet approved/declined) future holds count
 * (endAt >= now); confirmed/declined/expired/cancelled never block new requests.
 */
export async function countBuyerPendingHolds(
  userId: string,
  buyer: { buyerWhatsappE164?: string | null; conversationId?: string | null },
  now: Date,
): Promise<number> {
  const ids = [
    buyer.buyerWhatsappE164
      ? eq(viewings.buyerWhatsappE164, buyer.buyerWhatsappE164)
      : null,
    buyer.conversationId
      ? eq(viewings.conversationId, buyer.conversationId)
      : null,
  ].filter((c): c is NonNullable<typeof c> => c !== null);
  // No buyer identity to key on → can't attribute holds, so don't cap.
  if (ids.length === 0) return 0;
  const rows = await db
    .select({ id: viewings.id })
    .from(viewings)
    .where(
      and(
        eq(viewings.userId, userId),
        eq(viewings.status, 'pending'),
        gte(viewings.endAt, now),
        ids.length === 1 ? ids[0] : or(...ids),
      ),
    );
  return rows.length;
}

/**
 * SEC-02: count ALL future pending holds for one agent (any buyer). Used to
 * enforce MAX_AGENT_PENDING_HOLDS so multi-identity abuse cannot fill the
 * calendar even when each individual buyer stays under MAX_BUYER_PENDING_HOLDS.
 */
export async function countAgentPendingHolds(
  userId: string,
  now: Date,
): Promise<number> {
  const rows = await db
    .select({ id: viewings.id })
    .from(viewings)
    .where(
      and(
        eq(viewings.userId, userId),
        eq(viewings.status, 'pending'),
        gte(viewings.endAt, now),
      ),
    );
  return rows.length;
}

async function transition(
  id: string,
  scope: WorkspaceScope,
  to: 'confirmed' | 'declined' | 'cancelled',
  fromStatuses: ViewingRow['status'][],
  executor: WorkspaceScopeExecutor = db,
  extra: { buyerToken?: SQL } = {},
  condition?: SQL,
): Promise<ViewingRow | null> {
  if (scope.kind === 'organization' && scope.role === 'viewer') return null;
  const [row] = await executor
    .update(viewings)
    .set({
      status: to,
      decidedAt: new Date(),
      holdExpiresAt: null,
      updatedAt: new Date(),
      ...extra,
    })
    .where(
      and(
        eq(viewings.id, id),
        actorRecordPredicate(scope, viewings),
        inArray(viewings.status, fromStatuses),
        condition,
      ),
    )
    .returning();
  return row ?? null;
}

/**
 * The buyer gets their manage link with the request: without WhatsApp or email
 * that page is the only place they can see the agent's decision. Approval keeps
 * it, and only mints one for a viewing requested before links were issued early.
 * A visit whose time has passed cannot be confirmed: the buyer would be told to
 * come yesterday.
 */
export const approveViewing = (
  id: string,
  scope: WorkspaceScope,
  executor: WorkspaceScopeExecutor = db,
) =>
  transition(
    id,
    scope,
    'confirmed',
    ['pending'],
    executor,
    {
      buyerToken: sql`coalesce(${viewings.buyerToken}, ${randomBytes(16).toString('hex')})`,
    },
    gt(viewings.startAt, new Date()),
  );
export const declineViewing = (
  id: string,
  scope: WorkspaceScope,
  executor: WorkspaceScopeExecutor = db,
) => transition(id, scope, 'declined', ['pending'], executor);
/** A visit that took place gets an outcome instead: its buyer would be told it is off. */
export const cancelViewing = (
  id: string,
  scope: WorkspaceScope,
  executor: WorkspaceScopeExecutor = db,
) =>
  transition(
    id,
    scope,
    'cancelled',
    ['pending', 'confirmed'],
    executor,
    {},
    gt(viewings.startAt, new Date()),
  );

/**
 * Cancel the future pending/confirmed viewings of an agent's listing (used when
 * it is deleted), also those on a teammate's calendar from before the listing
 * changed hands. Returns the cancelled rows so the caller can notify the buyers. Only future viewings (endAt >= now) are touched — past history is
 * preserved as-is.
 */
export async function cancelViewingsForListing(
  userId: string,
  listingId: string,
  now: Date,
  executor: WorkspaceScopeExecutor = db,
): Promise<ViewingRow[]> {
  const [listing] = await executor
    .select({ userId: listings.userId, orgId: listings.orgId })
    .from(listings)
    .where(eq(listings.id, listingId))
    .limit(1);
  if (!listing || listing.userId !== userId) return [];
  const identity =
    listing.orgId === null
      ? and(eq(viewings.userId, userId), sql`${viewings.orgId} IS NULL`)
      : eq(viewings.orgId, listing.orgId);
  return executor
    .update(viewings)
    .set({
      status: 'cancelled',
      decidedAt: now,
      holdExpiresAt: null,
      updatedAt: now,
    })
    .where(
      and(
        identity,
        eq(viewings.listingId, listingId),
        inArray(viewings.status, ['pending', 'confirmed']),
        gte(viewings.endAt, now),
      ),
    )
    .returning();
}

/** Flip pending holds whose hold window has passed to `expired`. Returns them. */
export async function expireHolds(
  now: Date,
  executor: WorkspaceScopeExecutor = db,
): Promise<ViewingRow[]> {
  // One being decided or cancelled right now is left for the next run.
  const due = executor
    .select({ id: viewings.id })
    .from(viewings)
    .where(and(eq(viewings.status, 'pending'), lt(viewings.holdExpiresAt, now)))
    .for('update', { skipLocked: true });
  return executor
    .update(viewings)
    .set({ status: 'expired', updatedAt: new Date() })
    .where(inArray(viewings.id, due))
    .returning();
}

/**
 * Buyer-initiated cancel, authenticated ONLY by the opaque token in the link we
 * sent them. There is no session here, so the token both identifies the viewing
 * and authorizes the action: it is 128 bits, unique-indexed, and only ever
 * given to the buyer who booked.
 *
 * Only future pending/confirmed viewings are cancellable; a past or already
 * terminal viewing returns null so the page shows a neutral "nothing to do".
 */
export async function cancelViewingByBuyerToken(args: {
  token: string;
  now?: Date;
  executor?: WorkspaceScopeExecutor;
  onCancelled?: (
    viewing: ViewingRow,
    executor: JobOutboxTransaction,
  ) => Promise<void>;
}): Promise<{ ok: true; viewingId: string } | null> {
  const now = args.now ?? new Date();
  const executor = args.executor ?? db;
  const [row] = await executor
    .update(viewings)
    .set({
      status: 'cancelled',
      decidedAt: now,
      holdExpiresAt: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(viewings.buyerToken, args.token),
        inArray(viewings.status, ['pending', 'confirmed']),
        gte(viewings.startAt, now),
      ),
    )
    .returning();
  if (!row) return null;
  await args.onCancelled?.(row, executor as JobOutboxTransaction);
  return { ok: true, viewingId: row.id };
}

/** The next visit booked or requested in this thread that is not over yet. */
export async function upcomingVisit(
  conversationId: string,
  listingId?: string | null,
): Promise<Pick<ViewingRow, 'startAt' | 'buyerToken' | 'status'> | null> {
  const [row] = await db
    .select({
      startAt: viewings.startAt,
      buyerToken: viewings.buyerToken,
      status: viewings.status,
    })
    .from(viewings)
    .where(
      and(
        eq(viewings.conversationId, conversationId),
        listingId ? eq(viewings.listingId, listingId) : undefined,
        inArray(viewings.status, ['pending', 'confirmed']),
        gt(viewings.endAt, new Date()),
      ),
    )
    .orderBy(viewings.startAt)
    .limit(1);
  return row ?? null;
}

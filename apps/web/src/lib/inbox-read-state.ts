import { and, eq, sql } from 'drizzle-orm';
import {
  visibleConversationsPredicate,
  conversationReads,
  conversations,
  db,
  messages,
  resolveWorkspaceScope,
} from '@reeltor/db';
import {
  inboxVisibilityCondition,
  notOnSampleListingCondition,
} from './inbox-visibility';

/**
 * Floor used when a member has never opened a thread. Without it, the first
 * deploy of unread state would flag every historical conversation as new for
 * every member of a live account, which reads as breakage rather than a
 * feature. Anything whose last buyer message predates the ship date counts as
 * already read; everything after it behaves normally. Deliberately a constant,
 * not a migration backfill, so the migration stays purely additive.
 */
export const INBOX_UNREAD_EPOCH = new Date('2026-07-24T00:00:00.000Z');

/** Hard ceiling for the sidebar badge so the count query never scans an
 *  unbounded thread list. Anything at or above this renders as "99+". */
export const UNREAD_BADGE_CAP = 99;

/**
 * SQL predicate: TRUE when this conversation has a buyer message newer than
 * the member's last open. Correlated on `conversations.id`, so it composes into
 * any query that already selects from `conversations`.
 *
 * Direction is restricted to 'in' on purpose. Keying off `last_message_at`
 * would flag a thread unread the instant the agent themself replied from the
 * compose bar, and again every time the AI answered.
 */
export function unreadPredicate(userId: string) {
  // Bind the epoch as an ISO string + cast: drizzle/postgres-js rejects a raw
  // Date instance when it is embedded in a sql`` fragment (not a typed column).
  const epochIso = INBOX_UNREAD_EPOCH.toISOString();
  return sql<boolean>`EXISTS (
    SELECT 1 FROM ${messages} m
    WHERE m.conversation_id = ${conversations.id}
      AND m.direction = 'in'
      AND m.created_at > COALESCE(
        (SELECT cr.last_read_at FROM ${conversationReads} cr
          WHERE cr.conversation_id = ${conversations.id}
            AND cr.user_id = ${userId}),
        ${epochIso}::timestamptz
      )
  )`;
}

/**
 * Record that this member has seen the thread. Upsert on the composite PK so
 * concurrent tab opens collapse to one row. `at` is injectable for tests.
 *
 * NOT gated by assertNotViewer: read state is personal bookkeeping, and a
 * read-only Team viewer must still be able to clear their own badge.
 */
export async function markConversationRead(
  userId: string,
  conversationId: string,
  at: Date = new Date(),
): Promise<void> {
  await db
    .insert(conversationReads)
    .values({ userId, conversationId, lastReadAt: at })
    .onConflictDoUpdate({
      target: [conversationReads.userId, conversationReads.conversationId],
      set: { lastReadAt: at },
    });
}

/**
 * Unread thread count for the sidebar badge, capped at UNREAD_BADGE_CAP + 1 so
 * the query stops early instead of counting thousands of rows. Callers render
 * anything > UNREAD_BADGE_CAP as "99+".
 */
export async function countUnreadConversations(userId: string): Promise<number> {
  const scope = await resolveWorkspaceScope(userId);
  const capped = db
    .select({ one: sql<number>`1` })
    .from(conversations)
    .where(
      and(
        await visibleConversationsPredicate(scope),
        // Identical visibility to listConversationsForAgent. Counting a row the
        // list hides would strand the badge permanently lit.
        inboxVisibilityCondition(),
        notOnSampleListingCondition(),
        unreadPredicate(userId),
      ),
    )
    .limit(UNREAD_BADGE_CAP + 1)
    .as('capped');
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(capped);
  return row?.n ?? 0;
}

/**
 * Badge text for a raw unread count. `undefined` means "render no badge" so the
 * sidebar item stays byte-identical for an agent with a clean inbox. The count
 * itself is already clamped to UNREAD_BADGE_CAP + 1 by the query, so anything
 * above the cap prints as "99+" rather than an unbounded number.
 */
export function unreadBadgeLabel(count: number): string | undefined {
  if (count <= 0) return undefined;
  return count > UNREAD_BADGE_CAP ? `${UNREAD_BADGE_CAP}+` : String(count);
}

/** Clear a member's read marker for one thread (used by the "mark unread" path
 *  and by tests that need to reset state without touching messages). */
export async function clearConversationRead(
  userId: string,
  conversationId: string,
): Promise<void> {
  await db
    .delete(conversationReads)
    .where(
      and(
        eq(conversationReads.userId, userId),
        eq(conversationReads.conversationId, conversationId),
      ),
    );
}

/**
 * Render-safe wrapper for the detail page. Read-state bookkeeping is never
 * worth a 500: if the upsert fails (FK race with a concurrently deleted thread,
 * DB blip) the transcript still renders and the badge simply stays lit.
 */
export async function markConversationReadOnOpen(
  userId: string,
  conversationId: string,
): Promise<void> {
  try {
    await markConversationRead(userId, conversationId);
  } catch (err) {
    console.error('[inbox] mark-read failed', { userId, conversationId, err });
  }
}

import { and, eq, sql } from 'drizzle-orm';
import {
  conversations,
  db,
  listings,
  lockBuyers,
  lockWorkspaceTransition,
} from '@reeltor/db';
import type { Conversation } from '@reeltor/db';

let beforeWebConversationInsertForTests: (() => Promise<void>) | null = null;

export function __setBeforeWebConversationInsertForTests(
  hook: (() => Promise<void>) | null,
): void {
  beforeWebConversationInsertForTests = hook;
}

/**
 * Find-or-create the hidden conversation behind an anonymous web-chat session.
 * buyer_jid is deterministic from the widget's sessionId so reloads continue
 * the same thread. No lead row is created here — that happens at promotion
 * (when extractContact captures name + phone). pending_contact=true keeps the
 * thread out of every inbox/lead query until then. The returned thread's agent
 * need not be the listing's: use its own userId for alerts and replies.
 */
export async function ensureWebChatConversation(input: {
  agentUserId: string;
  listingId: string;
  sessionId: string;
}): Promise<Conversation> {
  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, input.agentUserId);

    const buyerJid = `web:${input.sessionId}`;
    const [listing] = await tx
      .select({ userId: listings.userId, orgId: listings.orgId })
      .from(listings)
      .where(eq(listings.id, input.listingId))
      .limit(1);
    if (!listing || listing.userId !== input.agentUserId) {
      throw new Error('listing not found for agent');
    }
    await lockBuyers(tx, listing);
    // In a team the thread may have been handed to a teammate: it is still this
    // visitor's chat.
    const session = and(
      listing.orgId === null
        ? and(
            eq(conversations.userId, listing.userId),
            sql`${conversations.orgId} IS NULL`,
          )
        : eq(conversations.orgId, listing.orgId),
      eq(conversations.buyerJid, buyerJid),
    );
    const validateListing = (conversation: Conversation): Conversation => {
      if (conversation.listingId !== input.listingId) {
        throw new Error('conversation session is assigned to another listing');
      }
      return conversation;
    };
    const [existing] = await tx
      .select()
      .from(conversations)
      .where(session)
      .limit(1);
    if (existing) return validateListing(existing);

    await beforeWebConversationInsertForTests?.();
    const [created] = await tx
      .insert(conversations)
      .values({
        userId: input.agentUserId,
        orgId: listing.orgId,
        listingId: input.listingId,
        buyerJid,
        channel: 'web',
        pendingContact: true,
        mode: 'auto',
        lastMessageAt: new Date(),
      })
      .onConflictDoNothing({
        target:
          listing.orgId === null
            ? [conversations.userId, conversations.buyerJid]
            : [conversations.orgId, conversations.buyerJid],
        where:
          listing.orgId === null
            ? sql`${conversations.orgId} IS NULL`
            : sql`${conversations.orgId} IS NOT NULL`,
      })
      .returning();
    if (created) return created;
    const [winner] = await tx
      .select()
      .from(conversations)
      .where(session)
      .limit(1);
    if (winner) return validateListing(winner);
    throw new Error('failed to create web chat conversation');
  });
}

import { and, eq, sql } from 'drizzle-orm';
import {
  AssignedRecordCollisionError,
  conversations,
  db,
  listings,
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
 * thread out of every inbox/lead query until then.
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
    const actorCondition =
      listing.orgId === null
        ? and(
            eq(conversations.userId, listing.userId),
            sql`${conversations.orgId} IS NULL`,
          )
        : and(
            eq(conversations.userId, listing.userId),
            eq(conversations.orgId, listing.orgId),
          );
    const validateListing = (conversation: Conversation): Conversation => {
      if (conversation.listingId !== input.listingId) {
        throw new Error('conversation session is assigned to another listing');
      }
      return conversation;
    };
    // Idempotency is actor-owned even though the Team uniqueness key is shared.
    // A concurrent insert may lose to another assignee; the loser re-selects only
    // its own row and reports an assignment collision instead of mutating theirs.
    const [existing] = await tx
      .select()
      .from(conversations)
      .where(and(actorCondition, eq(conversations.buyerJid, buyerJid)))
      .limit(1);
    if (existing) return validateListing(existing);

    if (listing.orgId !== null) {
      const [assignedElsewhere] = await tx
        .select({ id: conversations.id })
        .from(conversations)
        .where(
          and(
            eq(conversations.orgId, listing.orgId),
            eq(conversations.buyerJid, buyerJid),
          ),
        )
        .limit(1);
      if (assignedElsewhere) {
        throw new AssignedRecordCollisionError('conversation', buyerJid);
      }
    }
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
      .where(and(actorCondition, eq(conversations.buyerJid, buyerJid)))
      .limit(1);
    if (winner) return validateListing(winner);
    if (listing.orgId !== null) {
      const [assignedElsewhere] = await tx
        .select({ id: conversations.id })
        .from(conversations)
        .where(
          and(
            eq(conversations.orgId, listing.orgId),
            eq(conversations.buyerJid, buyerJid),
          ),
        )
        .limit(1);
      if (assignedElsewhere) {
        throw new AssignedRecordCollisionError('conversation', buyerJid);
      }
    }
    throw new Error('failed to create web chat conversation');
  });
}

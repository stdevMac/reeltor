import { and, eq, inArray, or, sql } from 'drizzle-orm';
import {
  AssignedRecordCollisionError,
  conversations,
  db,
  leads,
  lockWorkspaceTransition,
  users,
  viewings,
} from '@reeltor/db';
import type { Conversation } from '@reeltor/db';
import { e164ToJid, isWellFormedE164 } from './contact';

export interface PromoteWebChatResult {
  promoted: boolean;
  conversation: Conversation;
}

let beforeLeadInsertForTests: (() => Promise<void>) | null = null;
let beforePromotionUserLockForTests: (() => Promise<void>) | null = null;

export function __setPromotionBeforeLeadInsertForTests(
  hook: (() => Promise<void>) | null,
): void {
  beforeLeadInsertForTests = hook;
}

export function __setPromotionBeforeUserLockForTests(
  hook: (() => Promise<void>) | null,
): void {
  beforePromotionUserLockForTests = hook;
}

/**
 * Promote an anonymous web-chat conversation to a visible lead.
 *
 * Sets the buyer's name, flips pendingContact=false, and upserts a `leads` row
 * with `preferences.source='web_chat'`.
 *
 * The conversation KEEPS its `web:<sessionId>` jid — it does NOT adopt the
 * phone JID. The listing-chat route calls ensureWebChatConversation (which
 * looks the thread up by `web:<sessionId>`) on EVERY turn, so renaming the
 * conversation's jid would orphan the live session: the next buyer message
 * would miss the lookup and attempt to mint a fresh pending/hidden thread.
 * Buyers typically keep chatting after identifying themselves, so this is the
 * dominant path. The phone identity instead lives on the lead row's buyerJid
 * (for WhatsApp deep-linking) and in preferences.phone. Open viewing holds
 * for this thread that still have a `web:` JID get the phone stamped so
 * WhatsApp confirmations can actually send.
 *
 * Idempotent: a second call on an already-promoted conversation returns
 * `{promoted:false}` and changes nothing.
 *
 * @throws if `phoneE164` is not a well-formed E.164 number.
 */
export async function promoteWebChatConversation(input: {
  conversationId: string;
  name: string;
  phoneE164: string;
}): Promise<PromoteWebChatResult> {
  if (!isWellFormedE164(input.phoneE164)) {
    throw new Error(`invalid phone: ${input.phoneE164}`);
  }

  // The id is public input, so use an untrusted lookup only to discover which
  // actor transition lock to take. The transaction re-reads and validates the
  // conversation after the lock, before taking the user/child locks or writing.
  const [actor] = await db
    .select({ userId: conversations.userId })
    .from(conversations)
    .where(eq(conversations.id, input.conversationId))
    .limit(1);
  if (!actor) throw new Error('conversation not found');

  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, actor.userId);

    const [snapshot] = await tx
      .select()
      .from(conversations)
      .where(eq(conversations.id, input.conversationId))
      .limit(1);
    if (!snapshot || snapshot.userId !== actor.userId) {
      throw new Error('conversation not found');
    }

    // Idempotent — already promoted, so this path performs no mutation and
    // does not need to participate in the account-deletion lock order.
    if (!snapshot.pendingContact) {
      return { promoted: false, conversation: snapshot };
    }

    await beforePromotionUserLockForTests?.();

    // Global lock order for user-owned records is user -> child. Account
    // deletion takes the user lock before conversations; taking a key-share
    // lock here before the conversation mutation prevents the inverse
    // conversation -> user FK lock order and its deletion deadlock.
    const [lockedUser] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, snapshot.userId))
      .for('key share')
      .limit(1);
    if (!lockedUser) throw new Error('conversation not found');

    const snapshotIdentity =
      snapshot.orgId === null
        ? and(
            eq(conversations.id, snapshot.id),
            eq(conversations.userId, snapshot.userId),
            sql`${conversations.orgId} IS NULL`,
          )
        : and(
            eq(conversations.id, snapshot.id),
            eq(conversations.userId, snapshot.userId),
            eq(conversations.orgId, snapshot.orgId),
          );
    const [conv] = await tx
      .select()
      .from(conversations)
      .where(snapshotIdentity)
      .limit(1);
    if (!conv) throw new Error('conversation not found');

    // The row could have been promoted while this transaction waited for the
    // user lock. Re-check before collision work and the conditional update.
    if (!conv.pendingContact) {
      return { promoted: false, conversation: conv };
    }

    // The conversation keeps its `web:` jid so the widget's per-turn
    // ensureWebChatConversation lookup keeps resolving the SAME thread. The phone
    // JID is recorded on the lead row instead, for WhatsApp deep-linking.
    const phoneJid = e164ToJid(input.phoneE164);
    const leadIdentity =
      conv.orgId === null
        ? and(eq(leads.userId, conv.userId), sql`${leads.orgId} IS NULL`)
        : and(eq(leads.userId, conv.userId), eq(leads.orgId, conv.orgId));
    const conversationIdentity =
      conv.orgId === null
        ? and(
            eq(conversations.userId, conv.userId),
            sql`${conversations.orgId} IS NULL`,
          )
        : and(
            eq(conversations.userId, conv.userId),
            eq(conversations.orgId, conv.orgId),
          );
    const [assignedLead] = await tx
      .select({ id: leads.id })
      .from(leads)
      .where(and(leadIdentity, eq(leads.buyerJid, phoneJid)))
      .limit(1);
    if (!assignedLead && conv.orgId !== null) {
      const [sameTeamLead] = await tx
        .select({ id: leads.id })
        .from(leads)
        .where(and(eq(leads.orgId, conv.orgId), eq(leads.buyerJid, phoneJid)))
        .limit(1);
      if (sameTeamLead) {
        throw new AssignedRecordCollisionError('lead', phoneJid);
      }
    }

    const now = new Date();
    // Atomic claim of the promotion: flip pendingContact only when it is STILL
    // true (WHERE id=? AND pendingContact=true ... RETURNING). The SELECT above is
    // just a fast idempotent short-circuit / 404 — it is NOT the gate, because two
    // concurrent turns can both pass it (classic check-then-write race). The
    // conditional UPDATE makes exactly one writer win: the loser's UPDATE matches
    // zero rows, returns no row, and reports promoted:false, so the listing-chat
    // route fires notifyLeadArrived + maybeCelebrateFirstLead only once.
    const [updated] = await tx
      .update(conversations)
      .set({
        buyerName: input.name,
        pendingContact: false,
        lastMessageAt: now,
      })
      .where(
        and(
          eq(conversations.id, conv.id),
          conversationIdentity,
          eq(conversations.pendingContact, true),
        ),
      )
      .returning();

    // Lost the race — another concurrent promotion already flipped the flag.
    // Return the already-promoted row (re-read so the caller sees the winner's
    // state) and promoted:false so we don't double-notify.
    if (!updated) {
      const [current] = await tx
        .select()
        .from(conversations)
        .where(eq(conversations.id, conv.id))
        .limit(1);
      return { promoted: false, conversation: current ?? conv };
    }

    const leadValues = {
      userId: conv.userId,
      orgId: conv.orgId,
      conversationId: conv.id,
      buyerJid: phoneJid,
      preferences: { source: 'web_chat', phone: input.phoneE164 },
      state: 'soft' as const,
      lastUpdatedAt: now,
      lastMessageAt: now,
    };
    const updateLead = async (leadId: string): Promise<void> => {
      await tx
        .update(leads)
        .set({
          conversationId: conv.id,
          lastUpdatedAt: now,
          lastMessageAt: now,
          // A WhatsApp lead may already own (userId, phoneJid) with richer
          // extracted preferences (budget, beds, ...). Merge rather than clobber:
          // overlay the web_chat origin + phone onto whatever is there so the
          // promotion's signal lands without destroying accumulated data.
          preferences: sql`${leads.preferences} || ${JSON.stringify({
            source: 'web_chat',
            phone: input.phoneE164,
          })}::jsonb`,
        })
        .where(and(eq(leads.id, leadId), leadIdentity));
    };
    if (assignedLead) {
      await updateLead(assignedLead.id);
    } else {
      await beforeLeadInsertForTests?.();
      const [createdLead] = await tx
        .insert(leads)
        .values(leadValues)
        .onConflictDoNothing()
        .returning({ id: leads.id });
      if (!createdLead) {
        const [raceWinner] = await tx
          .select({ id: leads.id })
          .from(leads)
          .where(and(leadIdentity, eq(leads.buyerJid, phoneJid)))
          .limit(1);
        if (!raceWinner) {
          throw new AssignedRecordCollisionError('lead', phoneJid);
        }
        await updateLead(raceWinner.id);
      }
    }

    // Keep viewing.buyerJid on web:<session> so it still matches the
    // conversation row. Stamp only the captured phone; sendBuyer resolves
    // that E.164 when the JID is not a WhatsApp peer.
    await tx
      .update(viewings)
      .set({
        buyerWhatsappE164: input.phoneE164,
        buyerName: input.name,
        updatedAt: now,
      })
      .where(
        and(
          eq(viewings.conversationId, conv.id),
          inArray(viewings.status, ['pending', 'confirmed']),
          or(
            sql`${viewings.buyerJid} LIKE 'web:%'`,
            sql`${viewings.buyerWhatsappE164} IS NULL`,
          ),
        ),
      );

    return { promoted: true, conversation: updated };
  });
}

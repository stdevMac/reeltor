import { randomUUID } from 'node:crypto';
import { and, eq, or, sql } from 'drizzle-orm';
import {
  buyerOptedOut,
  conversations,
  db,
  jobOutbox,
  listings,
  messages,
} from '@reeltor/db';

export type FirstTouchScope = { userId: string; orgId: string | null };

export interface FirstTouchReservation {
  operationKey: string;
  ownerToken: string;
  scope: FirstTouchScope;
  conversationId?: string;
  bodyText?: string;
}

/**
 * Lightweight open-source first-touch reservation (no credit ledger).
 * Verifies the conversation still exists, the buyer has not opted out and was
 * not greeted yet, and returns a stable reservation
 * object so the outbound bridge can idempotently record the transcript row
 * keyed by `waMessageId = operationKey`.
 */
export async function reserveFirstTouchCredit(args: {
  operationKey: string;
  runnerUserId: string;
  conversationId: string;
  buyerJid: string;
  now?: Date;
}): Promise<FirstTouchReservation | null> {
  const [conv] = await db
    .select({ userId: conversations.userId, orgId: conversations.orgId })
    .from(conversations)
    .where(
      and(
        eq(conversations.id, args.conversationId),
        eq(conversations.buyerJid, args.buyerJid),
      ),
    )
    .limit(1);
  if (!conv) return null;
  // The buyer may have said STOP while this message was queued.
  const optedOut = await buyerOptedOut(db, {
    ...conv,
    buyerJid: args.buyerJid,
    conversationId: args.conversationId,
  });
  if (optedOut) return null;

  // succeedFirstTouchCredit wrote this row when the greeting went out. A stalled
  // or re-enqueued job must not greet the buyer twice.
  const [alreadySent] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, args.conversationId),
        or(
          eq(messages.waMessageId, args.operationKey),
          greetedByOldRelease(args.operationKey),
        ),
      ),
    )
    .limit(1);
  if (alreadySent) return null;

  return {
    operationKey: args.operationKey,
    ownerToken: randomUUID(),
    scope: { userId: conv.userId, orgId: conv.orgId },
    conversationId: args.conversationId,
  };
}

/**
 * Up to v1.4 the key had no listing, so a job from before the upgrade left
 * `wa-first-touch:<conversation>`; the listing is only in its outbox row.
 */
function greetedByOldRelease(operationKey: string) {
  const [kind, conversationId, listingId] = operationKey.split(':');
  return and(
    eq(messages.waMessageId, `${kind}:${conversationId}`),
    sql`EXISTS (
      SELECT 1 FROM ${jobOutbox}
      WHERE ${jobOutbox.dedupeKey} = ${`${kind}_${conversationId}`}
        AND ${jobOutbox.payload}->'command'->>'listingId' = ${listingId ?? ''}
    )`,
  );
}

export async function beginFirstTouchDelivery(
  reservation: FirstTouchReservation,
  attempt: {
    conversationId: string;
    buyerJid: string;
    bodyText: string;
    startedAt?: Date;
  },
): Promise<void> {
  reservation.conversationId = attempt.conversationId;
  reservation.bodyText = attempt.bodyText;
}

export async function markFirstTouchProviderStarted(
  _reservation: FirstTouchReservation,
  _startedAt = new Date(),
): Promise<void> {
  // No-op in OSS mode (no pending credit_operations row).
}

export async function markFirstTouchDeliveryUnknown(
  _reservation: FirstTouchReservation,
  _errorCode: string,
): Promise<void> {
  // No-op in OSS mode.
}

export async function succeedFirstTouchCredit(
  reservation: FirstTouchReservation,
  receipt?: { providerMessageId: string | null },
): Promise<void> {
  const { conversationId, bodyText } = reservation;
  if (!conversationId || !bodyText) return;
  await db.transaction(async (tx) => {
    const [first] = await tx
      .insert(messages)
      .values({
        conversationId,
        direction: 'out',
        senderJid: null,
        bodyText,
        waMessageId: reservation.operationKey,
        aiMeta: {
          source: 'ai_assist',
          firstTouch: true,
          deliveryState: 'accepted',
          providerMessageId: receipt?.providerMessageId ?? null,
        },
      })
      .onConflictDoNothing({
        target: [messages.conversationId, messages.waMessageId],
        where: sql`${messages.waMessageId} IS NOT NULL`,
      })
      .returning({ id: messages.id });
    if (!first) return;
    // The buyer answers about the listing they were just written about.
    const listingId = reservation.operationKey.split(':')[2];
    if (!listingId) return;
    await tx
      .update(conversations)
      .set({ listingId })
      .where(
        and(
          eq(conversations.id, conversationId),
          sql`EXISTS (SELECT 1 FROM ${listings} WHERE ${listings.id} = ${listingId}::uuid)`,
        ),
      );
  });
}

export async function failFirstTouchCredit(
  _reservation: FirstTouchReservation,
): Promise<void> {
  // No-op in OSS mode (no credit refund required).
}

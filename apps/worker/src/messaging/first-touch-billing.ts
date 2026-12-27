import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { conversations, db, messages } from '@reeltor/db';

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
 * Verifies the conversation still exists and was not greeted yet, and returns a stable reservation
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

  // succeedFirstTouchCredit wrote this row when the greeting went out. A stalled
  // or re-enqueued job must not greet the buyer twice.
  const [alreadySent] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, args.conversationId),
        eq(messages.waMessageId, args.operationKey),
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
  if (!reservation.conversationId || !reservation.bodyText) return;
  await db
    .insert(messages)
    .values({
      conversationId: reservation.conversationId,
      direction: 'out',
      senderJid: null,
      bodyText: reservation.bodyText,
      waMessageId: reservation.operationKey,
      aiMeta: {
        source: 'ai_assist',
        deliveryState: 'accepted',
        providerMessageId: receipt?.providerMessageId ?? null,
      },
    })
    .onConflictDoNothing({
      target: [messages.conversationId, messages.waMessageId],
      where: sql`${messages.waMessageId} IS NOT NULL`,
    });
}

export async function failFirstTouchCredit(
  _reservation: FirstTouchReservation,
): Promise<void> {
  // No-op in OSS mode (no credit refund required).
}

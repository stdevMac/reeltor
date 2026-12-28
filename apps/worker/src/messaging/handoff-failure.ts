import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { conversations, db, messages } from '@reeltor/db';
import type { WaOutboundPayload } from '../outbox-publisher.js';

const NOT_SENT = { delivery: 'failed', deliveryState: 'failed', errorCode: 'not_connected' };

/**
 * A queued message ran out of attempts without ever reaching WhatsApp (channel
 * off or broken). Show it as not delivered, which also lets the agent retry.
 */
export async function recordHandoffGivenUp(payload: WaOutboundPayload): Promise<void> {
  const { command } = payload;
  if (command.kind === 'agent_reply') {
    if (!command.messageId) return;
    const state = sql`${messages.aiMeta}->>'deliveryState'`;
    await db
      .update(messages)
      .set({
        aiMeta: sql`COALESCE(${messages.aiMeta}, '{}'::jsonb) || ${JSON.stringify(NOT_SENT)}::jsonb`,
      })
      .where(
        and(
          eq(messages.id, command.messageId),
          eq(messages.conversationId, command.conversationId),
          // Later states mean WhatsApp may have it.
          or(isNull(state), eq(state, 'reserved')),
        ),
      );
    return;
  }
  const [conversation] = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(eq(conversations.id, command.conversationId))
    .limit(1);
  if (!conversation) return;
  await db
    .insert(messages)
    .values({
      conversationId: conversation.id,
      direction: 'out',
      bodyText: command.text,
      waMessageId: `wa-first-touch:${conversation.id}:${command.listingId}`,
      aiMeta: { source: 'ai_assist', firstTouch: true, ...NOT_SENT },
    })
    // Any earlier outcome for this message stands.
    .onConflictDoNothing({
      target: [messages.conversationId, messages.waMessageId],
      where: sql`${messages.waMessageId} IS NOT NULL`,
    });
}

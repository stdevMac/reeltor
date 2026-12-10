import { afterAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { conversations, db, messages, users } from '@reeltor/db';
import {
  getManualDeliveryOperatorStatus,
  ManualDeliveryOperatorTokenLostError,
  reconcileManualDeliveryOperator,
} from './manual-delivery-operator';

const userIds: string[] = [];

afterAll(async () => {
  if (userIds.length > 0) {
    await db.delete(users).where(eq(users.id, userIds[0]!));
  }
});

describe('manual delivery operator service', () => {
  it('settles only the exact redacted reference and persists operator evidence', async () => {
    const [user] = await db
      .insert(users)
      .values({ email: `manual-operator-${crypto.randomUUID()}@test.local` })
      .returning();
    userIds.push(user!.id);
    const [conversation] = await db
      .insert(conversations)
      .values({
        userId: user!.id,
        buyerJid: '5491100000000@s.whatsapp.net',
        mode: 'taken_over',
      })
      .returning();
    const rawToken = crypto.randomUUID();
    const [message] = await db
      .insert(messages)
      .values({
        conversationId: conversation!.id,
        direction: 'out',
        bodyText: 'hello',
        aiMeta: {
          source: 'manual_agent',
          deliveryState: 'delivery_unknown',
          deliveryToken: rawToken,
          providerStarted: true,
        },
      })
      .returning();
    const status = await getManualDeliveryOperatorStatus(message!.id);
    if (status.state === 'not_found' || status.state === 'legacy') {
      throw new Error('operator status missing');
    }
    expect(JSON.stringify(status)).not.toContain(rawToken);
    await expect(
      reconcileManualDeliveryOperator({
        messageId: message!.id,
        leaseReference: '0'.repeat(64),
        reason: 'Kapso confirms this exact message was accepted.',
        outcome: { status: 'accepted', providerMessageId: 'wamid.exact' },
      }),
    ).rejects.toBeInstanceOf(ManualDeliveryOperatorTokenLostError);

    await reconcileManualDeliveryOperator({
      messageId: message!.id,
      leaseReference: status.leaseReference!,
      reason: 'Kapso confirms this exact message was accepted.',
      outcome: { status: 'accepted', providerMessageId: 'wamid.exact' },
    });
    const [settled] = await db
      .select({ aiMeta: messages.aiMeta })
      .from(messages)
      .where(eq(messages.id, message!.id));
    expect(settled?.aiMeta).toMatchObject({
      deliveryState: 'accepted',
      providerMessageId: 'wamid.exact',
      reconciliationReason: 'Kapso confirms this exact message was accepted.',
    });
  });
});

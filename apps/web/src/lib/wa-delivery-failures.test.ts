import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { notifyEscalation, notifyViewingNotice } = vi.hoisted(() => ({
  notifyEscalation: vi.fn(async () => ({ sent: true })),
  notifyViewingNotice: vi.fn(async () => ({ sent: true })),
}));
vi.mock('@reeltor/storage-notify', () => ({ notifyEscalation, notifyViewingNotice }));

const url = process.env.WORKER_TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe.skipIf(!url)('recordWaDeliveryFailure', () => {
  const userId = crypto.randomUUID();
  let dbm: typeof import('@reeltor/db');
  let lib: typeof import('./wa-delivery-failures');
  let conversationId: string;

  beforeEach(async () => {
    dbm = await import('@reeltor/db');
    lib = await import('./wa-delivery-failures');
    notifyEscalation.mockClear();
    notifyViewingNotice.mockClear();
    await dbm.db.delete(dbm.users).where(eq(dbm.users.id, userId));
    await dbm.db
      .insert(dbm.users)
      .values({ id: userId, email: `${userId}@test.local`, locale: 'es-AR' });
    const [conv] = await dbm.db
      .insert(dbm.conversations)
      .values({
        userId,
        buyerJid: '5491122223333@s.whatsapp.net',
        buyerName: 'Ana',
        mode: 'auto',
        lastMessageAt: new Date(),
      })
      .returning();
    conversationId = conv!.id;
  });

  afterAll(async () => {
    await dbm.db.delete(dbm.users).where(eq(dbm.users.id, userId));
  });

  async function send(
    direction: 'out' | 'escalation_out' | 'agent_reply_in',
    id: string,
    aiMeta: Record<string, unknown> = { source: 'ai_assist' },
  ) {
    const [row] = await dbm.db
      .insert(dbm.messages)
      .values({
        conversationId,
        direction,
        bodyText: 'texto',
        aiMeta: { providerMessageId: id, ...aiMeta },
      })
      .returning();
    return row!.id;
  }
  const metaOf = async (id: string) =>
    (
      await dbm.db
        .select({ aiMeta: dbm.messages.aiMeta })
        .from(dbm.messages)
        .where(eq(dbm.messages.id, id))
    )[0]!.aiMeta;

  it('flags only the message that was not delivered', async () => {
    const failed = await send('out', 'wamid.1');
    const fine = await send('out', 'wamid.2');
    await lib.recordWaDeliveryFailure({
      phoneNumberId: 'pn_1',
      providerMessageId: 'wamid.1',
      code: 131047,
    });
    expect(await metaOf(failed)).toMatchObject({
      source: 'ai_assist',
      delivery: 'failed',
      deliveryState: 'failed',
      errorCode: 'outside_window',
    });
    expect(await metaOf(fine)).not.toHaveProperty('delivery');
  });

  async function seedViewing() {
    const [row] = await dbm.db
      .insert(dbm.viewings)
      .values({
        userId,
        conversationId,
        buyerName: 'Ana',
        startAt: new Date(),
        endAt: new Date(Date.now() + 1_800_000),
        status: 'confirmed',
        source: 'whatsapp_ai',
      })
      .returning();
    return row!.id;
  }

  it.each([
    ['an answer of the AI', 'out', { source: 'ai_assist' }, 1],
    ['a reply from the phone of the agent', 'agent_reply_in', {}, 1],
    ['a reply from the inbox, which shows it', 'out', { source: 'manual_agent' }, 0],
  ] as const)('tells the agent when the buyer did not get %s', async (_n, direction, meta, emails) => {
    await send(direction, 'wamid.4', meta);
    const failure = { phoneNumberId: 'pn_1', providerMessageId: 'wamid.4', code: 131026 };
    await lib.recordWaDeliveryFailure(failure);
    await lib.recordWaDeliveryFailure(failure);
    expect(notifyEscalation).toHaveBeenCalledTimes(emails);
    if (emails) {
      expect(notifyEscalation).toHaveBeenCalledWith(
        expect.objectContaining({ said: null, note: expect.stringMatching(/^No pudimos.*texto$/s) }),
      );
    }
  });

  it('tells the agent of the visit when the buyer did not get a notice about it', async () => {
    const viewingId = await seedViewing();
    await send('out', 'wamid.5', {
      source: 'viewing_notification',
      deliveryKey: `wa-viewing:${viewingId}:decision:confirmed`,
    });
    await lib.recordWaDeliveryFailure({
      phoneNumberId: 'pn_1',
      providerMessageId: 'wamid.5',
      code: 131026,
    });
    expect(notifyEscalation).not.toHaveBeenCalled();
    expect(notifyViewingNotice).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        to: `${userId}@test.local`,
        kind: 'buyer_not_told',
        undelivered: 'texto',
      }),
    );
  });

  it('says nothing when the buyer cancelled the visit themselves', async () => {
    const viewingId = await seedViewing();
    const dedupeKey = `viewing-decision_${viewingId}_cancelled`;
    await dbm.db.insert(dbm.jobOutbox).values({
      topic: 'viewing-notification',
      dedupeKey,
      status: 'published',
      availableAt: new Date(),
      payload: { notification: { kind: 'buyer_decision', cancelReason: 'buyer' } },
    });
    for (const decision of ['cancelled', 'confirmed']) {
      await send('out', `wamid.own-${decision}`, {
        source: 'viewing_notification',
        deliveryKey: `wa-viewing:${viewingId}:decision:${decision}`,
      });
      await lib.recordWaDeliveryFailure({
        phoneNumberId: 'pn_1',
        providerMessageId: `wamid.own-${decision}`,
        code: 131047,
      });
      expect(notifyViewingNotice).toHaveBeenCalledTimes(decision === 'cancelled' ? 0 : 1);
    }
    await dbm.db.delete(dbm.jobOutbox).where(eq(dbm.jobOutbox.dedupeKey, dedupeKey));
  });

  it('emails the agent once when their own alert was not delivered', async () => {
    await send('escalation_out', 'wamid.3');
    const failure = { phoneNumberId: 'pn_1', providerMessageId: 'wamid.3', code: 131026 };
    await lib.recordWaDeliveryFailure(failure);
    await lib.recordWaDeliveryFailure(failure);
    expect(notifyEscalation).toHaveBeenCalledTimes(1);
    expect(notifyEscalation).toHaveBeenCalledWith(
      expect.objectContaining({
        to: `${userId}@test.local`,
        agentLocale: 'es-AR',
        buyerName: 'Ana',
        // The alert itself asks for an answer an email cannot take.
        said: null,
        note: null,
      }),
    );
  });

  it.each([
    ['emails a viewing alert once', {}, 1],
    ['does not repeat a request that has its own email', { email: { to: 'x' } }, 0],
  ])('%s', async (_name, extra, emails) => {
    const id = `wamid.${crypto.randomUUID()}`;
    const viewingId = await seedViewing();
    await dbm.db.insert(dbm.jobOutbox).values({
      topic: 'viewing-notification',
      dedupeKey: id,
      status: 'published',
      availableAt: new Date(),
      payload: {
        notification: { kind: 'agent_reminder', userId, viewingId },
        agentDelivery: { state: 'accepted', providerMessageId: id, text: 'visita' },
        ...extra,
      },
    });
    const failure = { phoneNumberId: 'pn_1', providerMessageId: id, code: 131026 };
    try {
      await lib.recordWaDeliveryFailure(failure);
      await lib.recordWaDeliveryFailure(failure);
      expect(notifyViewingNotice).toHaveBeenCalledTimes(emails);
      if (emails) {
        expect(notifyViewingNotice).toHaveBeenCalledWith(
          expect.objectContaining({
            to: `${userId}@test.local`,
            kind: 'reminder',
            buyerName: 'Ana',
          }),
        );
      }
    } finally {
      await dbm.db.delete(dbm.jobOutbox).where(eq(dbm.jobOutbox.dedupeKey, id));
    }
  });
});

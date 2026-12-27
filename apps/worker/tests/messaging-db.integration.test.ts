import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { resolveViewingCompositeTestDatabaseUrl } from './viewing-composite-test-database-url.js';

// Hard fence before any DB client import or mutation.
process.env.DATABASE_URL = resolveViewingCompositeTestDatabaseUrl();

let dbm: typeof import('@reeltor/db');
let outcome: typeof import('../src/viewing-outcome-sweep.js');
let firstTouch: typeof import('../src/messaging/first-touch-billing');
let leadMod: typeof import('../src/messaging/lead-extractor');
let recorderMod: typeof import('../src/messaging/message-recorder');
let senders: typeof import('../src/messaging/viewing-buyer-sender');

const userIds: string[] = [];

beforeAll(async () => {
  const globals = globalThis as {
    __reeltorDb__?: unknown;
    __reeltorPgClient__?: { end?: () => Promise<void> };
  };
  await globals.__reeltorPgClient__?.end?.().catch(() => {});
  globals.__reeltorDb__ = undefined;
  globals.__reeltorPgClient__ = undefined;
  vi.resetModules();
  dbm = await import('@reeltor/db');
  outcome = await import('../src/viewing-outcome-sweep.js');
  firstTouch = await import('../src/messaging/first-touch-billing');
  leadMod = await import('../src/messaging/lead-extractor');
  recorderMod = await import('../src/messaging/message-recorder');
  senders = await import('../src/messaging/viewing-buyer-sender');
}, 30_000);

afterEach(async () => {
  for (const id of userIds.splice(0)) {
    await dbm.db.delete(dbm.users).where(eq(dbm.users.id, id));
  }
});

async function seedUser(): Promise<string> {
  const id = crypto.randomUUID();
  await dbm.db.insert(dbm.users).values({ id, email: `${id}@test.local` });
  userIds.push(id);
  return id;
}

async function seedConversation(userId: string, buyerJid: string) {
  const [row] = await dbm.db
    .insert(dbm.conversations)
    .values({ userId, buyerJid, mode: 'auto', lastMessageAt: new Date() })
    .returning();
  return row!;
}

describe('claimDueViewings against real Postgres', () => {
  it('claims an ended viewing once and returns a real Date', async () => {
    const userId = await seedUser();
    const startAt = new Date('2026-06-01T17:00:00Z');
    const [viewing] = await dbm.db
      .insert(dbm.viewings)
      .values({
        userId,
        buyerJid: '5491122223333@s.whatsapp.net',
        startAt,
        endAt: new Date('2026-06-01T17:30:00Z'),
        status: 'confirmed',
        source: 'whatsapp_ai',
      } as never)
      .returning();
    const claim = () =>
      dbm.db.transaction((tx) =>
        outcome.claimDueViewings(tx as never, new Date('2026-06-02T00:00:00Z')),
      );
    const mine = (await claim()).filter((v) => v.id === viewing!.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.startAt).toEqual(startAt);
    expect((await claim()).filter((v) => v.id === viewing!.id)).toEqual([]);
  });
});

describe('first-touch greeting', () => {
  it('is not reserved again once the greeting was recorded', async () => {
    const userId = await seedUser();
    const buyerJid = '5491122224444@s.whatsapp.net';
    const conv = await seedConversation(userId, buyerJid);
    const args = {
      operationKey: `first-touch:${conv.id}`,
      runnerUserId: userId,
      conversationId: conv.id,
      buyerJid,
    };
    expect(await firstTouch.reserveFirstTouchCredit(args)).not.toBeNull();
    await dbm.db.insert(dbm.messages).values({
      conversationId: conv.id,
      direction: 'out',
      bodyText: 'hola',
      waMessageId: args.operationKey,
    });
    expect(await firstTouch.reserveFirstTouchCredit(args)).toBeNull();
  });
});

describe('lead extraction', () => {
  it('captures a soft lead with no model configured', async () => {
    const userId = await seedUser();
    const buyerJid = '5491122225555@s.whatsapp.net';
    const conv = await seedConversation(userId, buyerJid);
    await dbm.db.insert(dbm.messages).values({
      conversationId: conv.id,
      direction: 'in',
      bodyText: 'Hola, ¿sigue disponible?',
    });
    const out = await new leadMod.LeadExtractor({ userId, llm: null }).extract(
      buyerJid,
    );
    expect(out).toMatchObject({ nextState: 'soft', extracted: false });
    expect(out!.lead.buyerJid).toBe(buyerJid);
  });

  it('reads the newest messages of a long thread', async () => {
    const userId = await seedUser();
    const buyerJid = '5491122226666@s.whatsapp.net';
    const conv = await seedConversation(userId, buyerJid);
    const base = Date.parse('2026-06-01T00:00:00Z');
    await dbm.db.insert(dbm.messages).values(
      Array.from({ length: 70 }, (_, i) => ({
        conversationId: conv.id,
        direction: 'in' as const,
        bodyText: `msg-${i}-end`,
        createdAt: new Date(base + i * 1000),
      })),
    );
    let prompt = '';
    await new leadMod.LeadExtractor({
      userId,
      llm: {
        complete: async (args: unknown) => {
          prompt = JSON.stringify(args);
          return { text: '{}', model: 'fake' };
        },
      } as never,
    })
      .extract(buyerJid)
      .catch(() => null);
    expect(prompt).toContain('msg-69-end');
    expect(prompt).not.toContain('msg-0-end');
    expect(prompt.indexOf('msg-68-end')).toBeLessThan(prompt.indexOf('msg-69-end'));
  });
});

describe('Telegram buyers', () => {
  it('get a conversation on the telegram channel', async () => {
    const userId = await seedUser();
    const recorder = new recorderMod.DrizzleMessageRecorder(userId);
    await recorder.recordInbound('tg:777', 'hola', 'tg:777:1');
    const [conv] = await dbm.db
      .select({ channel: dbm.conversations.channel })
      .from(dbm.conversations)
      .where(eq(dbm.conversations.userId, userId));
    expect(conv?.channel).toBe('telegram');
  });

  it('receive the viewing decision', async () => {
    const userId = await seedUser();
    const conv = await seedConversation(userId, 'tg:778');
    const sent: string[] = [];
    const s = senders.createViewingSenders({
      assignedUserId: userId,
      sendToJid: async () => {},
      sendBuyerText: async (jid) => {
        sent.push(jid);
        return { providerMessageId: 'tg:778:5' };
      },
    });
    await s.sendBuyer({
      deliveryKey: `viewing-decision_${crypto.randomUUID()}`,
      conversationId: conv.id,
      buyerJid: 'tg:778',
      text: 'Confirmada',
    } as never);
    expect(sent).toEqual(['tg:778']);
  });
});

describe('agent notifications', () => {
  it.each(['agent_new_request', 'agent_reminder', 'agent_outcome_prompt'])(
    'delivers %s exactly once',
    async (kind) => {
      const userId = await seedUser();
      const viewingId = crypto.randomUUID();
      const deliveryKey = `${kind}_${viewingId}`;
      await dbm.db.insert(dbm.jobOutbox).values({
        topic: 'viewing-notification',
        dedupeKey: deliveryKey,
        status: 'pending',
        availableAt: new Date(),
        payload: { notification: { kind, userId, viewingId } },
      });
      const sendToJid = vi.fn(async () => {});
      const s = senders.createViewingSenders({
        assignedUserId: userId,
        sendToJid,
        sendBuyerText: async () => {},
      });
      const args = { deliveryKey, viewingId, jid: '5491100@s.whatsapp.net', text: 'x' };
      try {
        await s.sendAgent!(args as never);
        await s.sendAgent!(args as never);
        expect(sendToJid).toHaveBeenCalledTimes(1);
      } finally {
        await dbm.db
          .delete(dbm.jobOutbox)
          .where(eq(dbm.jobOutbox.dedupeKey, deliveryKey));
      }
    },
  );
});

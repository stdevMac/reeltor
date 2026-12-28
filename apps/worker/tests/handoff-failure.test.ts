import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

let dbm: typeof import('@reeltor/db');
let giveUp: typeof import('../src/messaging/handoff-failure.js')['recordHandoffGivenUp'];

beforeAll(async () => {
  const globals = globalThis as { __reeltorDb__?: unknown; __reeltorPgClient__?: unknown };
  globals.__reeltorDb__ = undefined;
  globals.__reeltorPgClient__ = undefined;
  vi.resetModules();
  dbm = await import('@reeltor/db');
  ({ recordHandoffGivenUp: giveUp } = await import('../src/messaging/handoff-failure.js'));
});

async function seedConversation() {
  const [user] = await dbm.db
    .insert(dbm.users)
    .values({ email: `${randomUUID()}@test.local` })
    .returning();
  const [conversation] = await dbm.db
    .insert(dbm.conversations)
    .values({ userId: user!.id, buyerJid: `${randomUUID()}@s.whatsapp.net` })
    .returning();
  return conversation!;
}

it('records a first message that never left as failed, once', async () => {
  const conversation = await seedConversation();
  const payload = {
    userId: conversation.userId!,
    orgId: null,
    command: {
      kind: 'first_touch' as const,
      buyerJid: conversation.buyerJid,
      text: 'Hola',
      conversationId: conversation.id,
      listingId: randomUUID(),
    },
  };
  await giveUp(payload);
  await giveUp(payload);
  const rows = await dbm.db
    .select()
    .from(dbm.messages)
    .where(eq(dbm.messages.conversationId, conversation.id));
  expect(rows).toHaveLength(1);
  expect(rows[0]!.aiMeta).toMatchObject({ deliveryState: 'failed' });
});

it('marks a reply failed only when WhatsApp cannot have it', async () => {
  const conversation = await seedConversation();
  const outcome = async (aiMeta: Record<string, unknown> | null) => {
    const [message] = await dbm.db
      .insert(dbm.messages)
      .values({ conversationId: conversation.id, direction: 'out', bodyText: 'x', aiMeta })
      .returning();
    await giveUp({
      userId: conversation.userId!,
      orgId: null,
      command: {
        kind: 'agent_reply',
        buyerJid: conversation.buyerJid,
        text: 'x',
        conversationId: conversation.id,
        listingId: null,
        messageId: message!.id,
      },
    });
    const [after] = await dbm.db
      .select()
      .from(dbm.messages)
      .where(eq(dbm.messages.id, message!.id));
    return after!.aiMeta?.deliveryState;
  };
  expect(await outcome(null)).toBe('failed');
  expect(await outcome({ deliveryState: 'reserved' })).toBe('failed');
  expect(await outcome({ deliveryState: 'in_flight' })).toBe('in_flight');
});

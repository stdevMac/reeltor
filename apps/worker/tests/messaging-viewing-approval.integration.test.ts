/** In suggest mode a buyer can only book visit times the agent has approved. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { FakeTransport } from '@reeltor/messaging';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

const userId = randomUUID();
const WORK = '5491100000001@s.whatsapp.net';
const AGENT = '5491100000002@s.whatsapp.net';
const BUYER = `${Date.now()}@s.whatsapp.net`;
let dbm: typeof import('@reeltor/db');
let composition: typeof import('../src/messaging/composition');

beforeAll(async () => {
  const globals = globalThis as { __reeltorDb__?: unknown; __reeltorPgClient__?: unknown };
  globals.__reeltorDb__ = undefined;
  globals.__reeltorPgClient__ = undefined;
  vi.resetModules();
  dbm = await import('@reeltor/db');
  composition = await import('../src/messaging/composition');
  await dbm.db.insert(dbm.users).values({ id: userId, email: `${userId}@test.local` });
  await dbm.db.insert(dbm.agentProfile).values({
    userId,
    slug: `approval-${userId}`,
    displayName: 'Caro',
    autonomyLevel: 'suggest',
  });
  await dbm.db.insert(dbm.availabilityWindows).values(
    [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      userId,
      weekday,
      startMinute: 9 * 60,
      endMinute: 18 * 60,
    })),
  );
});

afterAll(async () => {
  await dbm.db.delete(dbm.users).where(eq(dbm.users.id, userId));
});

it('stores the offer when it is sent, not when it is drafted', async () => {
  const [listing] = await dbm.db
    .insert(dbm.listings)
    .values({
      userId,
      slug: `l-${userId}`,
      addressFull: 'Calle 1',
      status: 'active',
      isPublished: true,
      acceptsViewings: true,
    })
    .returning();
  const [conversation] = await dbm.db
    .insert(dbm.conversations)
    .values({ userId, buyerJid: BUYER, listingId: listing!.id })
    .returning();
  const { openChoice } = await import('@reeltor/scheduling');
  /** What a number would pick if it arrived now. */
  const offer = async () =>
    (await openChoice(conversation!.id, { arriving: true }))?.choices ?? null;
  const transport = new FakeTransport({ ownJid: WORK });
  await transport.connect();
  const engine = composition.buildAgentEngine({
    userId,
    agentLocale: 'es-AR',
    agentWorkOwnJid: WORK,
    agentPersonalJid: AGENT,
    transport,
    llm: null,
  });
  engine.attach();
  const say = async (from: string, text: string) => {
    await transport.emitIncoming({
      fromJid: from,
      fromName: 'Ana',
      text,
      timestamp: new Date(),
      providerMessageId: randomUUID(),
      isGroup: false,
      isBroadcast: false,
      isFromMe: false,
    } as never);
    await engine.drain();
  };

  await say(BUYER, 'Hola, quiero visitar el departamento');
  expect(transport.sent.filter((m) => m.jid === BUYER)).toHaveLength(0);
  expect(await offer()).toBeNull();
  await say(AGENT, 'OK');
  expect(transport.sent.filter((m) => m.jid === BUYER)).toHaveLength(1);
  expect(await offer()).toMatchObject({ of: 'times', listingId: listing!.id });
});

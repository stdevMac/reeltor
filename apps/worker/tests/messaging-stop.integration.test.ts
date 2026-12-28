/** Stopping the module waits for what is being sent and refuses new work. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

const userId = randomUUID();
let dbm: typeof import('@reeltor/db');
let runtime: typeof import('../src/messaging/runtime.js');

beforeAll(async () => {
  const globals = globalThis as { __reeltorDb__?: unknown; __reeltorPgClient__?: unknown };
  globals.__reeltorDb__ = undefined;
  globals.__reeltorPgClient__ = undefined;
  vi.stubEnv('WA_TRANSPORT', 'fake');
  vi.stubEnv('TELEGRAM_BOT_TOKEN', '');
  vi.resetModules();
  dbm = await import('@reeltor/db');
  runtime = await import('../src/messaging/runtime.js');
  await dbm.db.insert(dbm.users).values({ id: userId, email: `${userId}@test.local` });
  await dbm.db
    .insert(dbm.agentProfile)
    .values({ userId, slug: `stop-${userId}`, displayName: 'Caro' });
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await dbm.db.delete(dbm.users).where(eq(dbm.users.id, userId));
});

it('finishes a reply that is on its way and rejects the next one', async () => {
  const [conversation] = await dbm.db
    .insert(dbm.conversations)
    .values({ userId, buyerJid: `${Date.now()}@s.whatsapp.net` })
    .returning();
  const [message] = await dbm.db
    .insert(dbm.messages)
    .values({ conversationId: conversation!.id, direction: 'out', bodyText: 'Hola' })
    .returning();
  const job = {
    userId,
    orgId: null,
    command: {
      kind: 'agent_reply' as const,
      buyerJid: conversation!.buyerJid,
      text: 'Hola',
      conversationId: conversation!.id,
      listingId: null,
      messageId: message!.id,
    },
  };
  const silent = { info() {}, warn() {}, error() {}, debug() {} };
  const handle = await runtime.startMessagingModule({
    redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
    logger: silent as never,
    enqueueDeferredEscalation: async () => {},
    skipSettingsSubscription: true,
  });
  let settled = false;
  const sending = handle.deliverWaOutbound(job).finally(() => (settled = true));
  const stopping = handle.stop();
  await expect(handle.deliverWaOutbound(job)).rejects.toThrow();
  await stopping;
  expect(settled).toBe(true);
  await expect(sending).resolves.toBeUndefined();
});

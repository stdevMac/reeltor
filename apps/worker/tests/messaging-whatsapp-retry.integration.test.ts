/** WhatsApp that is down at boot comes up later, with Telegram working all along. */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import IORedis from 'ioredis';
import {
  backlogKey,
  WaControlPublisher,
  WaInboundPublisher,
  type InboundWireMessage,
} from '@reeltor/messaging';
import { publishAgentMessage } from '@reeltor/scheduling';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
const userId = randomUUID();
const PHONE = '+5491122229999';
const silent = { info() {}, warn() {}, error() {}, debug() {} };
let dbm: typeof import('@reeltor/db');
let runtime: typeof import('../src/messaging/runtime.js');
let redis: IORedis;
let sidecarUp = false;
let sent: string[] = [];
let handle: Awaited<ReturnType<typeof runtime.startMessagingModule>> | null = null;
let retry: () => Promise<void>;
const enqueueDeferredEscalation = vi.fn(async () => {});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

beforeAll(async () => {
  const globals = globalThis as { __reeltorDb__?: unknown; __reeltorPgClient__?: unknown };
  globals.__reeltorDb__ = undefined;
  globals.__reeltorPgClient__ = undefined;
  for (const [key, value] of Object.entries({
    WA_TRANSPORT: 'evolution',
    EVOLUTION_API_URL: 'http://evolution.test',
    EVOLUTION_API_KEY: 'k',
    TELEGRAM_BOT_TOKEN: '1:T',
    TELEGRAM_MODE: 'polling',
    PRIMARY_AGENT: `retry-${userId}`,
    OPENROUTER_API_KEY: '',
    LLM_API_KEY: '',
    LLM_BASE_URL: '',
  })) {
    vi.stubEnv(key, value);
  }
  vi.resetModules();
  dbm = await import('@reeltor/db');
  runtime = await import('../src/messaging/runtime.js');
  redis = new IORedis(redisUrl);
  await dbm.db.insert(dbm.users).values({ id: userId, email: `${userId}@test.local` });
  await dbm.db.insert(dbm.agentProfile).values({
    userId,
    slug: `retry-${userId}`,
    displayName: 'Caro',
    personalWhatsappE164: '+5491155550001',
  });
  // Linked before the worker started.
  await dbm.markWaConnected(userId, '5491155550002@s.whatsapp.net', 'evolution');
});

beforeEach(async () => {
  sidecarUp = false;
  sent = [];
  enqueueDeferredEscalation.mockClear();
  // Nothing in this test may reach the network.
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('http://evolution.test')) {
      if (!sidecarUp) throw new Error('ECONNREFUSED');
      if (url.includes('/message/sendText/')) {
        sent.push(`wa:${JSON.parse(String(init?.body)).text}`);
        return json({ key: { id: randomUUID() } });
      }
      return json({ instance: { state: 'open' } });
    }
    if (!url.startsWith('https://api.telegram.org')) throw new Error('no network');
    const method = url.split('/').pop();
    if (method === 'getMe') return json({ ok: true, result: { id: 1, username: 'b' } });
    if (method === 'sendMessage') {
      sent.push(`tg:${JSON.parse(String(init?.body)).text}`);
      return json({ ok: true, result: { message_id: 9 } });
    }
    if (method === 'getUpdates') {
      return new Promise<Response>((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
      );
    }
    return json({ ok: true, result: true });
  });
  const realSetInterval = globalThis.setInterval;
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((
    fn: () => Promise<void>,
    ms: number,
  ) => {
    if (ms === 60_000) retry = fn;
    return realSetInterval(fn, ms);
  }) as never);
  handle = await runtime.startMessagingModule({
    redisUrl,
    logger: silent as never,
    enqueueDeferredEscalation,
    skipSettingsSubscription: true,
  });
});

afterEach(async () => {
  await handle?.stop();
  handle = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await redis.del(backlogKey(userId));
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await redis.quit();
  await dbm.db.delete(dbm.users).where(eq(dbm.users.id, userId));
});

/** What the queue runs for a reply typed in the inbox; call it again to retry. */
async function queueReply(buyerJid: string, text: string) {
  const [conv] = await dbm.db
    .insert(dbm.conversations)
    .values({ userId, buyerJid, mode: 'taken_over', lastMessageAt: new Date() })
    .onConflictDoNothing()
    .returning();
  const conversationId =
    conv?.id ??
    (
      await dbm.db
        .select({ id: dbm.conversations.id })
        .from(dbm.conversations)
        .where(eq(dbm.conversations.buyerJid, buyerJid))
    )[0]!.id;
  const [message] = await dbm.db
    .insert(dbm.messages)
    .values({ conversationId, direction: 'out', bodyText: text })
    .returning();
  return () => handle!.deliverWaOutbound({
    userId,
    orgId: null,
    command: {
      kind: 'agent_reply',
      buyerJid,
      text,
      conversationId,
      listingId: null,
      messageId: message!.id,
    },
  });
}

const reply = async (buyerJid: string, text: string) =>
  (await queueReply(buyerJid, text))();

const wire = (text: string): InboundWireMessage => ({
  fromE164: PHONE,
  fromName: 'Ana',
  text,
  providerMessageId: randomUUID(),
  nonTextKind: null,
  timestampMs: Date.now(),
  media: null,
  channel: 'whatsapp',
});

const received = async () =>
  (
    await dbm.db
      .select({ text: dbm.messages.bodyText, jid: dbm.conversations.buyerJid })
      .from(dbm.messages)
      .innerJoin(
        dbm.conversations,
        eq(dbm.messages.conversationId, dbm.conversations.id),
      )
      .where(eq(dbm.conversations.userId, userId))
  ).map((row) => row.text);

const WA_BUYER = `${PHONE.slice(1)}@s.whatsapp.net`;

it('serves Telegram, holds WhatsApp back, and picks it up on retry', async () => {
  const publisher = new WaInboundPublisher(redis);
  await reply('tg:77', 'hola telegram');
  expect(sent).toEqual(['tg:hola telegram']);
  // Nobody took it, so the webhook keeps the message in the backlog.
  expect(await publisher.publishInbound(userId, wire('temprano'))).toBe(0);
  // The queue retries what it cannot deliver yet.
  const waiting = await queueReply(WA_BUYER, 'hola whatsapp');
  await expect(waiting()).rejects.toThrow('not connected');

  // The agent's own number is on WhatsApp too: queued, not lost.
  await publishAgentMessage(redis, userId, 'Buen día');
  await vi.waitFor(() =>
    expect(enqueueDeferredEscalation).toHaveBeenCalledExactlyOnceWith(
      { userId, summary: 'Buen día', conversationId: undefined, digest: true },
      expect.any(Number),
    ),
  );

  await retry();
  expect(await publisher.publishInbound(userId, wire('todavía no'))).toBe(0);

  sidecarUp = true;
  await retry();
  expect(await publisher.publishInbound(userId, wire('ahora sí'))).toBe(1);
  await vi.waitFor(async () => expect(await received()).toContain('ahora sí'));
  await waiting();
  await reply('tg:77', 'sigo acá');
  expect(sent).toEqual(
    expect.arrayContaining(['wa:hola whatsapp', 'tg:sigo acá']),
  );
}, 30_000);

it('connects when the agent asks, and disconnecting leaves Telegram on', async () => {
  const control = new WaControlPublisher(redis);
  const listeners = async () =>
    Number((await redis.pubsub('NUMSUB', `wa:inbound:${userId}`))[1]);
  sidecarUp = true;
  await control.publishCommand(userId, { kind: 'connect' } as never);
  await vi.waitFor(async () => expect(await listeners()).toBe(1));

  await control.publishCommand(userId, { kind: 'disconnect' } as never);
  await vi.waitFor(async () => expect(await listeners()).toBe(0));
  await reply('tg:78', 'seguimos');
  expect(sent).toContain('tg:seguimos');

  await control.publishCommand(userId, { kind: 'connect' } as never);
  await vi.waitFor(async () => expect(await listeners()).toBe(1));
}, 30_000);

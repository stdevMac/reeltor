/** Reminders about a waiting buyer reach the agent even outside the 24 h window. */
import { randomUUID } from 'node:crypto';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { eq } from 'drizzle-orm';
import IORedis from 'ioredis';
import { publishAgentMessage } from '@reeltor/scheduling';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

const { notifyEscalation } = vi.hoisted(() => ({ notifyEscalation: vi.fn() }));
vi.mock('@reeltor/storage-notify/notify', async (original) => ({
  ...(await original<object>()),
  notifyEscalation,
}));

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
const userId = randomUUID();
const silent = { info() {}, warn() {}, error() {}, debug() {} };
const enqueueDeferredEscalation = vi.fn(async () => {});
const freeForm = vi.fn();
let dbm: typeof import('@reeltor/db');
let runtime: typeof import('../src/messaging/runtime.js');
let fake: { prototype: object };
let redis: IORedis;
let conversationId: string;
let handle: Awaited<ReturnType<typeof runtime.startMessagingModule>> | null = null;

beforeAll(async () => {
  const globals = globalThis as { __reeltorDb__?: unknown; __reeltorPgClient__?: unknown };
  globals.__reeltorDb__ = undefined;
  globals.__reeltorPgClient__ = undefined;
  vi.stubEnv('WA_TRANSPORT', 'fake');
  vi.stubEnv('TELEGRAM_BOT_TOKEN', '');
  vi.resetModules();
  dbm = await import('@reeltor/db');
  runtime = await import('../src/messaging/runtime.js');
  fake = (await import('@reeltor/messaging')).FakeTransport;
  redis = new IORedis(redisUrl);
  await dbm.db.insert(dbm.users).values({ id: userId, email: `${userId}@test.local` });
  await dbm.db.insert(dbm.agentProfile).values({
    userId,
    slug: `alerts-${userId}`,
    displayName: 'Caro',
    personalWhatsappE164: '+5491155550000',
  });
  const [conversation] = await dbm.db
    .insert(dbm.conversations)
    .values({ userId, buyerJid: `${Date.now()}@s.whatsapp.net` })
    .returning();
  conversationId = conversation!.id;
});

beforeEach(() => {
  vi.clearAllMocks();
  notifyEscalation.mockResolvedValue({ sent: true });
  freeForm.mockRejectedValue(Object.assign(new Error('131047'), { code: 131047 }));
  Object.assign(fake.prototype, { sendTextTracked: freeForm });
});

afterEach(async () => {
  await handle?.stop();
  handle = null;
  delete (fake.prototype as { sendTemplate?: unknown }).sendTemplate;
  vi.stubEnv('WA_ESCALATION_TEMPLATE_NAME', '');
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await redis.quit();
  await dbm.db.delete(dbm.users).where(eq(dbm.users.id, userId));
});

async function start() {
  handle = await runtime.startMessagingModule({
    redisUrl,
    logger: silent as never,
    enqueueDeferredEscalation,
    skipSettingsSubscription: true,
  });
  return handle;
}

it('sends a refused reminder as the approved template', async () => {
  vi.stubEnv('WA_ESCALATION_TEMPLATE_NAME', 'aviso');
  const sendTemplate = vi.fn(async () => ({ providerMessageId: 'wamid.reping' }));
  Object.assign(fake.prototype, { sendTemplate });
  await start();
  await publishAgentMessage(redis, userId, 'Ana espera', conversationId);
  await vi.waitFor(async () => {
    const rows = await dbm.db
      .select({ aiMeta: dbm.messages.aiMeta })
      .from(dbm.messages)
      .where(eq(dbm.messages.conversationId, conversationId));
    expect(rows.map((r) => r.aiMeta?.providerMessageId)).toEqual(['wamid.reping']);
  });
  await handle!.stop();
  expect(sendTemplate).toHaveBeenCalledTimes(1);
  expect(notifyEscalation).not.toHaveBeenCalled();
  expect(enqueueDeferredEscalation).not.toHaveBeenCalled();
});

it('emails a refused reminder once when there is no template', async () => {
  await start();
  await publishAgentMessage(redis, userId, 'Ana espera', conversationId);
  await vi.waitFor(() => expect(notifyEscalation).toHaveBeenCalled());
  await handle!.stop();
  expect(notifyEscalation).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ to: `${userId}@test.local`, said: null, note: null }),
  );
  expect(enqueueDeferredEscalation).not.toHaveBeenCalled();
});

it('queues the reminder when the email does not go out either', async () => {
  notifyEscalation.mockResolvedValue({ sent: false, skipped: 'no_transport' });
  await start();
  await publishAgentMessage(redis, userId, 'Ana espera', conversationId);
  await vi.waitFor(() =>
    expect(enqueueDeferredEscalation).toHaveBeenCalledExactlyOnceWith(
      { userId, summary: 'Ana espera', conversationId },
      expect.any(Number),
    ),
  );
});

it('does not email a refused digest', async () => {
  await start();
  await publishAgentMessage(redis, userId, 'Buen día');
  await vi.waitFor(() => expect(freeForm).toHaveBeenCalled());
  await handle!.stop();
  expect(notifyEscalation).not.toHaveBeenCalled();
});

it('fails the job when the only channel, email, was not sent', async () => {
  notifyEscalation.mockResolvedValue({ sent: false, skipped: 'no_transport' });
  await start();
  // Somebody this worker has no WhatsApp for.
  const other = randomUUID();
  await dbm.db.insert(dbm.users).values({ id: other, email: `${other}@test.local` });
  try {
    await expect(
      handle!.deliverDeferredEscalation({ userId: other, summary: 'Ana espera' }),
    ).rejects.toThrow('agent email not sent: no_transport');
  } finally {
    await dbm.db.delete(dbm.users).where(eq(dbm.users.id, other));
  }
});

describe('an alert held for business hours', () => {
  let thread: string;
  const at = (minute: number) => new Date(Date.now() - 3_600_000 + minute * 60_000);
  const add = (minute: number, row: Record<string, unknown>) =>
    dbm.db
      .insert(dbm.messages)
      .values({ conversationId: thread, createdAt: at(minute), ...row } as never);
  const setMode = (mode: string) =>
    dbm.db
      .update(dbm.conversations)
      .set({ mode: mode as never })
      .where(eq(dbm.conversations.id, thread));
  const deliver = () =>
    handle!.deliverDeferredEscalation({
      userId,
      summary: 'Ana preguntó: ¿mascotas?',
      conversationId: thread,
      alertId: `alert-${thread}`,
      agentLocale: 'es-AR',
    });

  beforeEach(async () => {
    freeForm.mockResolvedValue({ providerMessageId: `wamid.${randomUUID()}` });
    const [row] = await dbm.db
      .insert(dbm.conversations)
      .values({ userId, buyerJid: `${randomUUID()}@s.whatsapp.net`, mode: 'awaiting_agent' })
      .returning();
    thread = row!.id;
    await add(0, { direction: 'in', bodyText: '¿mascotas?', waMessageId: `${thread}.1` });
    await add(1, {
      direction: 'escalation_out',
      bodyText: 'alert',
      aiMeta: {
        alertId: `alert-${thread}`,
        coversThrough: `${thread}.1`,
        heldUntil: Date.now(),
      },
    });
    await start();
  });

  it('is sent once, with what the buyer added, and starts the reminders', async () => {
    await add(2, { direction: 'in', bodyText: '¿y expensas?', waMessageId: `${thread}.2` });
    await add(3, { direction: 'in', bodyText: 'ok gracias', waMessageId: `${thread}.3` });
    await deliver();
    await deliver();
    expect(freeForm).toHaveBeenCalledTimes(1);
    const text = freeForm.mock.calls[0]![1] as string;
    expect(text).toContain('¿mascotas?');
    expect(text).toContain('¿y expensas?');
    expect(text).not.toContain('gracias');
    const [row] = await dbm.db
      .select()
      .from(dbm.conversations)
      .where(eq(dbm.conversations.id, thread));
    expect(Date.now() - row!.lastEscalatedAt!.getTime()).toBeLessThan(60_000);
  });

  it('is not sent again when the job runs twice', async () => {
    await deliver();
    await deliver();
    expect(freeForm).toHaveBeenCalledTimes(1);
  });

  it('is dropped when the chat is back with the AI, which asks again', async () => {
    await setMode('auto');
    await deliver();
    expect(freeForm).not.toHaveBeenCalled();
  });

  it('is dropped when the agent answered in the inbox', async () => {
    await add(2, { direction: 'out', bodyText: 'Sí', aiMeta: { source: 'manual_agent' } });
    await setMode('taken_over');
    await deliver();
    expect(freeForm).not.toHaveBeenCalled();
    expect(notifyEscalation).not.toHaveBeenCalled();
  });

  it.each([
    [
      'an automatic viewing reminder went out',
      { source: 'viewing_notification', deliveryState: 'accepted' },
    ],
    ['a viewing notice was shown', { source: 'web_chat', viewingNotice: true }],
    [
      "the agent's reply never reached the buyer",
      { source: 'manual_agent', delivery: 'failed', deliveryState: 'failed' },
    ],
  ])('still goes out when %s', async (_, aiMeta) => {
    await add(2, { direction: 'out', bodyText: 'Recordatorio: mañana 9:30', aiMeta });
    await deliver();
    expect(freeForm).toHaveBeenCalledTimes(1);
    expect(freeForm.mock.calls[0]![1]).toContain('¿mascotas?');
  });

  it('is dropped when the buyer opted out', async () => {
    await setMode('opted_out');
    await deliver();
    // Queued by a version that did not mark its alerts.
    await handle!.deliverDeferredEscalation({ userId, summary: 'x', conversationId: thread });
    expect(freeForm).not.toHaveBeenCalled();
    expect(notifyEscalation).not.toHaveBeenCalled();
  });
});

it('never turns a queued digest into an alert email', async () => {
  await start();
  await expect(
    handle!.deliverDeferredEscalation({ userId, summary: 'Buen día', digest: true }),
  ).rejects.toThrow();
  expect(notifyEscalation).not.toHaveBeenCalled();
});

it('sends no digest when only Telegram is on', async () => {
  vi.stubEnv('WA_TRANSPORT', 'disabled');
  vi.stubEnv('TELEGRAM_BOT_TOKEN', '1:test');
  // Nothing in this test may reach the network.
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith('https://api.telegram.org')) throw new Error('no network');
    if (url.endsWith('/getUpdates')) {
      return new Promise<Response>((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
      );
    }
    return new Response(JSON.stringify({ ok: true, result: { id: 1, username: 'b' } }));
  });
  try {
    await start();
    expect(await publishAgentMessage(redis, userId, 'Buen día')).toBeGreaterThan(0);
    // Handled in order, so the digest is done once this alert is.
    await publishAgentMessage(redis, userId, 'Ana espera', conversationId);
    await vi.waitFor(() => expect(notifyEscalation).toHaveBeenCalled());
    await handle!.stop();
    expect(notifyEscalation.mock.calls.map(([mail]) => [mail.to, mail.said])).toEqual([
      [`${userId}@test.local`, null],
    ]);
    expect(enqueueDeferredEscalation).not.toHaveBeenCalled();
  } finally {
    vi.stubEnv('WA_TRANSPORT', 'fake');
    vi.stubEnv('TELEGRAM_BOT_TOKEN', '');
    vi.unstubAllGlobals();
  }
});

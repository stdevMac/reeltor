/**
 * Whatever happens to it on the way, a notice to the agent is seen once: on
 * their WhatsApp or in their email. Every kind against every outcome, through
 * the real worker and, for refusals Meta reports later, the real web handler.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import IORedis from 'ioredis';
import { backlogKey, WaInboundPublisher } from '@reeltor/messaging';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

type Builders = typeof import('@reeltor/storage-notify/notify');
/** What the agent reads in their mail, as the real builders write it. */
const mail = vi.hoisted(() => {
  const emails: string[] = [];
  const send =
    <M>(build: (m: M) => { subject: string; html: string }) =>
    async (m: M) => {
      const { subject, html } = build(m);
      emails.push(`${subject}\n${html}`);
      return { sent: true };
    };
  return {
    emails,
    mocked: (real: Builders) => ({
      ...real,
      notifyEscalation: send(real.buildEscalationEmail),
      notifyViewingNotice: send(real.buildViewingNoticeEmail),
    }),
  };
});
vi.mock('@reeltor/storage-notify/notify', async (original) => mail.mocked(await original<Builders>()));
vi.mock('@reeltor/storage-notify', async (original) => mail.mocked(await original<Builders>()));
vi.mock('@/lib/public-url', () => ({ publicOrigin: () => 'https://example.com' }));
const { emails } = mail;

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
const silent = { info() {}, warn() {}, error() {}, debug() {} };
const number = () => `54911${Math.floor(1e7 + Math.random() * 9e7)}`;
const META = number();
let dbm: typeof import('@reeltor/db');
let runtime: typeof import('../src/messaging/runtime.js');
let reping: typeof import('../src/escalation-reping.js');
let recordWaDeliveryFailure: (f: object) => Promise<void>;
let redis: IORedis;
let handle: Awaited<ReturnType<typeof runtime.startMessagingModule>>;
let userId: string;
let personal: string;
let buyer: string;
let outcome: Outcome;
type Language = 'en' | 'es-AR' | 'pt-BR';
let locale: Language = 'es-AR';
let buyerRefuses: boolean;
/** Provider ids of what the agent's phone was sent, and what it shows. */
let accepted: string[];
let shown: string[];
/** Telegram updates nobody has picked up yet. */
let updates: object[];
const deferred: object[] = [];

const OUTCOMES = [
  'sent',
  'refused at once',
  'refused later',
  'nobody knows',
  'WhatsApp is off',
  'everything is off',
  'the agent writes from the same number',
] as const;
type Outcome = (typeof OUTCOMES)[number];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const refusal = () => json({ error: { code: 131026, message: 'undeliverable' } }, 400);

beforeAll(async () => {
  const globals = globalThis as { __reeltorDb__?: unknown; __reeltorPgClient__?: unknown };
  globals.__reeltorDb__ = undefined;
  globals.__reeltorPgClient__ = undefined;
  for (const [key, value] of Object.entries({
    WA_META_ACCESS_TOKEN: 't',
    WA_META_PHONE_NUMBER_ID: `pn-${randomUUID()}`,
    WA_META_DISPLAY_PHONE_NUMBER: `+${META}`,
    WA_ESCALATION_TEMPLATE_NAME: '',
    TELEGRAM_MODE: 'polling',
    OPENROUTER_API_KEY: '',
    LLM_API_KEY: '',
    LLM_BASE_URL: '',
  })) {
    vi.stubEnv(key, value);
  }
  vi.resetModules();
  dbm = await import('@reeltor/db');
  runtime = await import('../src/messaging/runtime.js');
  reping = await import('../src/escalation-reping.js');
  const web = new URL('../../web/src/lib/wa-delivery-failures.ts', import.meta.url).pathname;
  ({ recordWaDeliveryFailure } = await import(/* @vite-ignore */ web));
  redis = new IORedis(redisUrl);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await redis.quit();
});

beforeEach(async () => {
  accepted = [];
  shown = [];
  updates = [];
  emails.length = 0;
  deferred.length = 0;
  userId = randomUUID();
  personal = number();
  buyer = number();
  await dbm.db
    .insert(dbm.users)
    .values({ id: userId, email: `${userId}@test.local`, name: 'Ana', locale: 'es-AR' });
  await dbm.db.insert(dbm.agentProfile).values({
    userId, slug: `an-${userId}`, displayName: 'Ana', timezone: 'UTC', languages: ['es-AR'],
  });
  // Nothing in this test may reach the network.
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://api.telegram.org')) {
      if (!url.endsWith('/getUpdates')) {
        return json({ ok: true, result: { id: 1, username: 'b', message_id: 1 } });
      }
      if (updates.length > 0) return json({ ok: true, result: updates.splice(0) });
      return new Promise<Response>((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
      );
    }
    if (!url.startsWith('https://graph.facebook.com')) throw new Error('no network');
    if (init?.method !== 'POST') return json({ id: 'x' });
    const { to, text } = JSON.parse(String(init.body)) as { to: string; text?: { body: string } };
    if (to === buyer) return buyerRefuses ? refusal() : json({ messages: [{ id: randomUUID() }] });
    if (outcome === 'refused at once') return refusal();
    // It may have arrived. The agent must not depend on it.
    if (outcome === 'nobody knows') throw new TypeError('fetch failed');
    const id = `wamid.${randomUUID()}`;
    accepted.push(id);
    if (outcome !== 'refused later') shown.push(text?.body ?? '');
    return json({ messages: [{ id }] });
  });
});
afterEach(async () => {
  await handle.stop();
  vi.unstubAllGlobals();
  await redis.del(backlogKey(userId));
  await dbm.db.delete(dbm.jobOutbox).where(eq(dbm.jobOutbox.dedupeKey, `an-${userId}`));
  await dbm.db.delete(dbm.users).where(eq(dbm.users.id, userId));
});

async function visit(hours = 1) {
  const startAt = new Date(Date.now() + hours * 3_600_000);
  const [row] = await dbm.db
    .insert(dbm.viewings)
    .values({
      userId,
      buyerName: 'Carla',
      startAt,
      endAt: new Date(startAt.getTime() + 1_800_000),
      status: 'confirmed',
      source: 'public_page',
    })
    .returning();
  return {
    userId,
    viewingId: row!.id,
    buyerName: 'Carla',
    startAtIso: startAt.toISOString(),
    listingId: null,
    listingLabel: 'San Telmo',
    agentPersonalJid: `${personal}@s.whatsapp.net`,
    inboxUrl: 'https://example.com',
    agentTimezone: 'UTC',
    locale,
  };
}

/** As the outbox and then the queue handle it, with the queue's retries. */
async function queueNotice(notification: { kind: string; [key: string]: unknown }) {
  const deliveryKey = `an-${userId}`;
  await dbm.db.insert(dbm.jobOutbox).values({
    topic: 'viewing-notification',
    dedupeKey: deliveryKey,
    status: 'published',
    availableAt: new Date(),
    payload: { notification },
  });
  const job = {
    // index.ts adds the key to those for the agent alone.
    notification: notification.kind.startsWith('agent_')
      ? { ...notification, deliveryKey }
      : notification,
    emailedSeparately: false,
  } as never;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await handle.deliverViewingNotification(job);
    } catch {
      if (attempt === 3) await handle.giveUpViewingNotification(job);
    }
  }
}

async function waitingThread() {
  const [row] = await dbm.db
    .insert(dbm.conversations)
    .values({
      userId,
      buyerJid: `${buyer}@s.whatsapp.net`,
      mode: 'awaiting_agent',
      lastMessageAt: new Date(),
      lastEscalatedAt: new Date(Date.now() - 86_400_000),
    })
    .returning();
  return row!.id;
}

/**
 * Nobody reads the answer to an email, so none may ask for one, in any of the
 * ways our WhatsApp messages do. And what it quotes as said by the buyer is what
 * the buyer wrote.
 */
function expectHonestEmail(html: string): void {
  const text = html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ');
  expect(text).not.toMatch(
    /reply (here|ok)|respond[eé] (acá|ok)|responda (aqui|ok)|start your reply|empezá tu respuesta|comece sua resposta|what should i tell|qué le digo|o que respondo|\/(take|handback)|\[#/i,
  );
  if (!/what they said|lo que dijo|o que disse/i.test(text)) return;
  const quoted = /<blockquote[^>]*>([\s\S]*?)<\/blockquote>/.exec(html)?.[1];
  expect(BUYER_WROTE).toContain(quoted);
}
const BUYER_WROTE = ['Quiero hablar con una persona', '¿mascotas?'];

const KINDS: Record<string, { does: () => Promise<unknown>; never?: Outcome }> = {
  'new request': { does: async () => queueNotice({ kind: 'agent_new_request', ...(await visit()) }) },
  reminder: { does: async () => queueNotice({ kind: 'agent_reminder', ...(await visit()) }) },
  outcome: { does: async () => queueNotice({ kind: 'agent_outcome_prompt', ...(await visit()) }) },
  ...Object.fromEntries(
    ['confirmed', 'declined', 'expired', 'cancelled', 'reminder'].map((decision) => [
      `the buyer was not told: ${decision}`,
      {
        does: async () =>
          queueNotice({
            ...(decision === 'reminder'
              ? { kind: 'buyer_reminder' }
              : { kind: 'buyer_decision', decision }),
            ...(await visit()),
            conversationId: await waitingThread(),
            buyerJid: `${buyer}@s.whatsapp.net`,
            buyerLocale: locale,
          }),
      },
    ]),
  ),
  'a buyer asks for the agent': {
    // Without a channel no buyer can write.
    never: 'everything is off',
    does: async () => {
      const text = 'Quiero hablar con una persona';
      if (outcome === 'WhatsApp is off') {
        updates.push({
          update_id: 1,
          message: {
            message_id: 5,
            date: Math.floor(Date.now() / 1000),
            chat: { id: Number(buyer), type: 'private' },
            from: { id: Number(buyer), is_bot: false, first_name: 'Carla' },
            text,
          },
        });
        // The poll that is already waiting answers with nothing.
        await handle.reload();
        return;
      }
      await new WaInboundPublisher(redis).publishInbound(userId, {
        fromE164: `+${buyer}`,
        fromName: 'Carla',
        text,
        providerMessageId: randomUUID(),
        nonTextKind: null,
        timestampMs: Date.now(),
        media: null,
        channel: 'whatsapp',
      });
    },
  },
  'an alert held for the morning': {
    does: async () => {
      const conversationId = await waitingThread();
      const alertId = randomUUID();
      await dbm.db.insert(dbm.messages).values([
        { conversationId, direction: 'in', bodyText: '¿mascotas?', waMessageId: `${alertId}.1`, createdAt: new Date(Date.now() - 2000) },
        {
          conversationId,
          direction: 'escalation_out',
          bodyText: 'alert',
          aiMeta: { alertId, coversThrough: `${alertId}.1`, heldUntil: Date.now() },
        },
      ]);
      await handle.deliverDeferredEscalation({
        userId,
        summary: 'Carla preguntó: ¿mascotas? ¿Qué le digo? [#ABC]',
        email: { said: '¿mascotas?', note: null },
        conversationId,
        alertId,
        agentLocale: locale,
      });
    },
  },
  'a buyer is still waiting': {
    does: async () => {
      const conversationId = await waitingThread();
      const deps = reping.makeDefaultEscalationRepingDeps(redis, (alert) =>
        handle.deliverDeferredEscalation(alert),
      );
      const done = await reping.runEscalationReping({
        ...deps,
        listStaleEscalations: async () => [
          { conversationId, userId, locale, buyerLabel: 'Carla', pingCount: 0 },
        ],
      });
      expect(done.pinged).toBe(1);
    },
  },
};

it.each([
  ['es-AR', 'Anotado', 'con Carla'],
  ['pt-BR', 'Anotado', 'com Carla'],
  ['en', 'Noted', 'with Carla'],
] as const)('the outcome prompt can be quoted, and the agent hears so in %s', async (locale, noted, withBuyer) => {
  outcome = 'sent';
  vi.stubEnv('WA_TRANSPORT', 'meta-cloud');
  vi.stubEnv('TELEGRAM_BOT_TOKEN', '');
  await dbm.db
    .update(dbm.agentProfile)
    .set({ personalWhatsappE164: `+${personal}`, languages: [locale] })
    .where(eq(dbm.agentProfile.userId, userId));
  handle = await runtime.startMessagingModule({
    redisUrl,
    logger: silent as never,
    enqueueDeferredEscalation: async () => {},
    skipSettingsSubscription: true,
  });
  const asked = await visit();
  await queueNotice({ kind: 'agent_outcome_prompt', ...asked });
  // Another visit and a waiting buyer: only the quote says what "2" is about.
  await visit(3);
  await waitingThread();
  const say = (text: string) =>
    new WaInboundPublisher(redis).publishInbound(userId, {
      fromE164: `+${personal}`,
      fromName: 'Ana',
      text,
      providerMessageId: randomUUID(),
      nonTextKind: null,
      timestampMs: Date.now(),
      media: null,
      channel: 'whatsapp',
      quotedMessageId: accepted[0],
    } as never);
  const outcomes = async () =>
    (
      await dbm.db.select().from(dbm.viewings).where(eq(dbm.viewings.userId, userId))
    ).map((v) => [v.id === asked.viewingId, v.outcome]);
  await say('sí');
  await vi.waitFor(() => expect(shown).toHaveLength(2), 5_000);
  expect(shown[1]).toContain(withBuyer);
  expect((await outcomes()).map(([, o]) => o)).toEqual([null, null]);
  await say('2');
  await vi.waitFor(() => expect(shown).toHaveLength(3), 5_000);
  expect(shown[2]).toContain(noted);
  expect(shown[2]).toContain(withBuyer);
  expect(await outcomes()).toEqual(expect.arrayContaining([[true, 'no_show'], [false, null]]));
  // It stays as it was recorded.
  await say('1');
  await vi.waitFor(() => expect(shown).toHaveLength(4), 5_000);
  expect(await outcomes()).toEqual(expect.arrayContaining([[true, 'no_show']]));
}, 30_000);

// The email is the only one of them that looks different in each language.
const RUNS = OUTCOMES.flatMap((which) => {
  const always = which === 'refused later' || which === 'the agent writes from the same number';
  const languages: Language[] = always ? ['es-AR', 'en', 'pt-BR'] : ['es-AR'];
  return languages.map((language): [Outcome, Language] => [which, language]);
});
it.each(['sent', 'WhatsApp is off', 'everything is off'] as const)(
  'nobody is sent to a buyer who cancelled their own visit: %s',
  async (which) => {
    outcome = which;
    locale = 'es-AR';
    buyerRefuses = true;
    vi.stubEnv('WA_TRANSPORT', which === 'sent' ? 'meta-cloud' : 'disabled');
    vi.stubEnv('TELEGRAM_BOT_TOKEN', which === 'WhatsApp is off' ? '1:test' : '');
    await dbm.db
      .update(dbm.agentProfile)
      .set({ personalWhatsappE164: `+${personal}` })
      .where(eq(dbm.agentProfile.userId, userId));
    handle = await runtime.startMessagingModule({
      redisUrl,
      logger: silent as never,
      enqueueDeferredEscalation: async () => {},
      skipSettingsSubscription: true,
    });
    const about = {
      ...(await visit()),
      conversationId: await waitingThread(),
      buyerJid: `${buyer}@s.whatsapp.net`,
      buyerLocale: locale,
    };
    const cancelled = { kind: 'buyer_decision', decision: 'cancelled', ...about };
    await queueNotice({ ...cancelled, cancelReason: 'buyer' });
    expect([...shown, ...emails]).toEqual([]);
    // The same message about what somebody else decided is reported.
    await dbm.db.delete(dbm.jobOutbox).where(eq(dbm.jobOutbox.dedupeKey, `an-${userId}`));
    await dbm.db.delete(dbm.messages).where(eq(dbm.messages.conversationId, about.conversationId));
    await queueNotice({ ...cancelled, cancelReason: 'agent' });
    expect([...shown, ...emails]).toHaveLength(1);
  },
  30_000,
);

describe.each(RUNS)('%s, %s', (which, language) => {
  const kinds = Object.keys(KINDS).filter((kind) => KINDS[kind]!.never !== which);
  it.each(kinds)('%s: seen exactly once', async (kind) => {
    outcome = which;
    locale = language;
    await dbm.db.update(dbm.users).set({ locale }).where(eq(dbm.users.id, userId));
    buyerRefuses = kind.startsWith('the buyer was not told');
    if (which === 'the agent writes from the same number') personal = META;
    const off = which === 'WhatsApp is off' || which === 'everything is off';
    vi.stubEnv('WA_TRANSPORT', off ? 'disabled' : 'meta-cloud');
    vi.stubEnv('TELEGRAM_BOT_TOKEN', which === 'WhatsApp is off' ? '1:test' : '');
    vi.stubEnv('PRIMARY_AGENT', `an-${userId}`);
    await dbm.db
      .update(dbm.agentProfile)
      .set({ personalWhatsappE164: `+${personal}`, languages: [locale] })
      .where(eq(dbm.agentProfile.userId, userId));
    handle = await runtime.startMessagingModule({
      redisUrl,
      logger: silent as never,
      enqueueDeferredEscalation: async (alert) => void deferred.push(alert),
      skipSettingsSubscription: true,
    });
    await KINDS[kind]!.does();
    const expectsWhatsapp = which === 'sent' || which === 'refused later';
    await vi.waitFor(
      () => expect(accepted.length + emails.length).toBeGreaterThan(0),
      10_000,
    );
    // What is still being recorded, or would go out a second time.
    await new Promise((resolve) => setTimeout(resolve, 150));
    await handle.stop();
    if (which === 'refused later') {
      expect(accepted).toHaveLength(1);
      const failure = { providerMessageId: accepted[0], code: 131026 };
      await recordWaDeliveryFailure(failure);
      // Meta repeats its webhooks.
      await recordWaDeliveryFailure(failure);
    }
    expect(accepted).toHaveLength(expectsWhatsapp ? 1 : 0);
    expect({ shown: shown.length, emails: emails.length, deferred }).toEqual({
      shown: which === 'sent' ? 1 : 0,
      emails: which === 'sent' ? 0 : 1,
      deferred: [],
    });
    if (buyerRefuses) {
      // With the words the buyer did not get.
      expect([...shown, ...emails][0]).toMatch(
        /visita|reserva|Confirmado|ese horario|esse horário|viewing|hold|Confirmed|that time/i,
      );
    }
    emails.forEach(expectHonestEmail);
  }, 30_000);
});

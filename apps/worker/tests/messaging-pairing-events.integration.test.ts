/**
 * Connect, scan, log out, Disconnect, a new number, another provider, a restart
 * while the provider is down: in any order the worker listens, tells the agent
 * and knows the agent's phone exactly as the page says.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import IORedis from 'ioredis';
import { backlogKey, resolveMessagingConfig, WaControlPublisher, WaInboundPublisher } from '@reeltor/messaging';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

const emails: string[] = [];
vi.mock('@reeltor/storage-notify/notify', async (original) => ({
  ...(await original<object>()),
  notifyEscalation: async (mail: { to: string }) => {
    emails.push(mail.to);
    return { sent: true };
  },
  notifyViewingNotice: async (mail: { kind: string }) => {
    emails.push(mail.kind);
    return { sent: true };
  },
}));

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
const silent = { info() {}, warn() {}, error() {}, debug() {} };
const META = `54911${Math.floor(1e7 + Math.random() * 9e7)}`;
const PHONES = [0, 1].map(() => `54911${Math.floor(1e7 + Math.random() * 9e7)}`);
const OTHER = `54911${Math.floor(1e7 + Math.random() * 9e7)}`;
const metaId = `pn-${randomUUID()}`;
type Provider = 'evolution' | 'meta-cloud';

let dbm: typeof import('@reeltor/db');
let runtime: typeof import('../src/messaging/runtime.js');
let redis: IORedis;
let handle: Awaited<ReturnType<typeof runtime.startMessagingModule>> | null = null;
let retry: () => Promise<void>;
let userId: string;
/** The outside world: the phone linked in Evolution, and whether it answers. */
let linked: string | null;
let providerUp: boolean;
let sent: Array<{ by: Provider; to: string; text: string }> = [];

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const instance = () => `reeltor_${userId.slice(0, 8)}`;

beforeAll(async () => {
  const globals = globalThis as { __reeltorDb__?: unknown; __reeltorPgClient__?: unknown };
  globals.__reeltorDb__ = undefined;
  globals.__reeltorPgClient__ = undefined;
  for (const [key, value] of Object.entries({
    EVOLUTION_API_URL: 'http://evolution.test',
    EVOLUTION_API_KEY: 'k',
    EVOLUTION_INSTANCE_PREFIX: 'reeltor',
    WA_META_ACCESS_TOKEN: 't',
    WA_META_PHONE_NUMBER_ID: metaId,
    WA_META_DISPLAY_PHONE_NUMBER: `+${META}`,
    TELEGRAM_BOT_TOKEN: '',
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
});

beforeEach(() => {
  linked = null;
  providerUp = true;
  // Nothing in this test may reach the network.
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!providerUp) throw new TypeError('ECONNREFUSED');
    if (url.startsWith('https://graph.facebook.com/')) {
      if (init?.method !== 'POST') return json({ id: metaId });
      expect(url).toContain(`/${metaId}/`);
      const body = JSON.parse(String(init.body)) as { to: string; text?: { body: string } };
      sent.push({ by: 'meta-cloud', to: body.to, text: body.text?.body ?? '' });
      return json({ messages: [{ id: randomUUID() }] });
    }
    if (!url.startsWith('http://evolution.test')) throw new Error('no network');
    if (url.includes('/message/sendText/')) {
      const body = JSON.parse(String(init?.body)) as { number: string; text: string };
      sent.push({ by: 'evolution', to: body.number, text: body.text });
      return json({ key: { id: randomUUID() } });
    }
    if (url.includes('/instance/logout/')) {
      linked = null;
      return json({});
    }
    if (url.includes('/instance/fetchInstances')) {
      return json([{ name: instance(), ownerJid: linked && `${linked}@s.whatsapp.net` }]);
    }
    return json(linked ? { instance: { state: 'open' } } : { code: 'qr' });
  });
  const realSetInterval = globalThis.setInterval;
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((
    fn: () => Promise<void>,
    ms: number,
  ) => {
    if (ms === 60_000) retry = fn;
    return realSetInterval(fn, ms);
  }) as never);
});

afterEach(async () => {
  await handle?.stop();
  handle = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await redis.quit();
});

const start = async () => {
  handle = await runtime.startMessagingModule({
    redisUrl,
    logger: silent as never,
    enqueueDeferredEscalation: async () => {},
    skipSettingsSubscription: true,
  });
};
const command = (kind: 'connect' | 'disconnect') =>
  new WaControlPublisher(redis).publishCommand(userId, { kind });
const listeners = async () =>
  Number((await redis.pubsub('NUMSUB', `wa:inbound:${userId}`))[1]);
const pairing = () => dbm.loadWhatsappPairing(userId);

let seed = 5;
const pick = (n: number) => {
  seed = (seed * 48271) % 2147483647;
  return seed % n;
};
const provider = () => process.env.WA_TRANSPORT as Provider;

/** What the routes store is tested in apps/web/tests/whatsapp-pairing-events. */
const steps: Record<string, () => Promise<void>> = {
  connect: async () => {
    const p = await pairing();
    const row =
      provider() === 'meta-cloud'
        ? {
            phoneNumberId: metaId,
            displayPhoneNumber: `+${META}`,
            workJid: `${META}@s.whatsapp.net`,
            connectionType: 'meta-cloud',
            lastConnectedAt: new Date(),
          }
        : {
            phoneNumberId: instance(),
            displayPhoneNumber: null,
            workJid: p.ownJid,
            connectionType: 'evolution',
            lastConnectedAt: p.usable ? new Date() : null,
          };
    const set = { ...row, lastDisconnectReason: null };
    await dbm.db
      .insert(dbm.whatsappSessions)
      .values({ userId, ...set })
      .onConflictDoUpdate({ target: dbm.whatsappSessions.userId, set });
    await command('connect');
    const works = provider() === 'meta-cloud' || linked !== null;
    await vi.waitFor(async () => expect((await pairing()).usable).toBe(works), 5_000);
  },
  scan: async () => {
    if (provider() !== 'evolution') return;
    linked = PHONES[pick(2)]!;
    if (await dbm.markWaConnected(userId, `${linked}@s.whatsapp.net`, 'evolution')) {
      await command('connect');
    } else {
      // Nobody can scan a code that is not shown.
      linked = null;
    }
  },
  'phone logged out': async () => {
    if (provider() !== 'evolution' || !(await pairing()).session) return;
    linked = null;
    await dbm.markWaDisconnected(userId, '401');
  },
  disconnect: async () => {
    await dbm.markWaDisconnected(userId, 'manual_disconnect');
    await command('disconnect');
    await vi.waitFor(async () => expect(await listeners()).toBe(0), 5_000);
  },
  'save personal number': async () => {
    await dbm.db
      .update(dbm.agentProfile)
      .set({ personalWhatsappE164: `+${[...PHONES, META, OTHER][pick(4)]}` })
      .where(eq(dbm.agentProfile.userId, userId));
  },
  'change of provider': async () => {
    vi.stubEnv('WA_TRANSPORT', provider() === 'evolution' ? 'meta-cloud' : 'evolution');
    await handle!.reload();
  },
  'save a setting': () => handle!.reload(),
  'restart while the provider is down': async () => {
    await handle!.stop();
    providerUp = false;
    await start();
    await retry();
    providerUp = true;
    await retry();
  },
};

/** The message of the agent's own phone is a command, never a new buyer. */
async function check(story: string) {
  if ((await pairing()).usable) {
    const real = provider() === 'evolution' ? linked : META;
    await vi.waitFor(
      async () => expect((await pairing()).ownJid, story).toBe(`${real}@s.whatsapp.net`),
      5_000,
    );
  }
  const p = await pairing();
  if (p.usable) await vi.waitFor(async () => expect(await listeners(), story).toBe(1), 5_000);

  const startAt = new Date(Date.now() + 3_600_000);
  const [visit] = await dbm.db
    .insert(dbm.viewings)
    .values({
      userId,
      startAt,
      endAt: new Date(startAt.getTime() + 1_800_000),
      status: 'confirmed',
      source: 'public_page',
    })
    .returning();
  const deliveryKey = `pairing-${visit!.id}`;
  const notification = {
    kind: 'agent_reminder',
    userId,
    viewingId: visit!.id,
    startAtIso: startAt.toISOString(),
    agentPersonalJid: 'stale@s.whatsapp.net',
    inboxUrl: 'https://example.com',
    agentTimezone: 'UTC',
    locale: 'es-AR',
  };
  await dbm.db.insert(dbm.jobOutbox).values({
    topic: 'viewing-notification',
    dedupeKey: deliveryKey,
    status: 'published',
    availableAt: new Date(),
    payload: { notification },
  });
  sent = [];
  emails.length = 0;
  await handle!.deliverViewingNotification({
    notification: { ...notification, deliveryKey },
    emailedSeparately: false,
  } as never);
  await dbm.db.delete(dbm.jobOutbox).where(eq(dbm.jobOutbox.dedupeKey, deliveryKey));
  await dbm.db.delete(dbm.viewings).where(eq(dbm.viewings.id, visit!.id));
  expect(
    { whatsapp: sent.map((m) => [m.by, m.to]), emails: [...emails] },
    story,
  ).toEqual(
    p.noticesTo === 'whatsapp'
      ? { whatsapp: [[provider(), p.agentJid!.split('@')[0]]], emails: [] }
      : { whatsapp: [], emails: ['reminder'] },
  );

  if (p.usable && p.agentJid) {
    const phone = p.agentJid.split('@')[0]!;
    sent = [];
    await new WaInboundPublisher(redis).publishInbound(userId, {
      fromE164: `+${phone}`,
      fromName: 'Ana',
      text: '/help',
      providerMessageId: randomUUID(),
      nonTextKind: null,
      timestampMs: Date.now(),
      media: null,
      channel: 'whatsapp',
    });
    await vi.waitFor(() => expect(sent.map((m) => m.to), story).toEqual([phone]), 5_000);
    const threads = await dbm.db
      .select()
      .from(dbm.conversations)
      .where(eq(dbm.conversations.userId, userId));
    expect(threads, story).toEqual([]);
  }
}

/** Rare by chance: a phone still linked in Evolution after some time on Meta. */
const BACK_AND_FORTH = [
  'scan', 'change of provider', 'connect', 'change of provider', 'connect',
  'restart while the provider is down', 'disconnect', 'save a setting', 'connect', 'scan',
];

it('the worker does what the page says after every step', async () => {
  for (let run = 0; run < 40; run++) {
    userId = randomUUID();
    linked = null;
    await dbm.db.insert(dbm.users).values({ id: userId, email: `${userId}@test.local` });
    await dbm.db
      .insert(dbm.agentProfile)
      .values({ userId, slug: `pe-${userId}`, displayName: 'Ana', timezone: 'UTC' });
    await steps['save personal number']!();
    vi.stubEnv('WA_TRANSPORT', run === 0 || pick(2) ? 'evolution' : 'meta-cloud');
    const story: string[] = [provider()];
    await start();
    await check(story.join());
    for (let i = 0; i < 10; i++) {
      // Often enough linked to be worth breaking.
      const names = [...Object.keys(steps), 'connect', 'scan', 'scan', 'change of provider'];
      const name = run === 0 ? BACK_AND_FORTH[i]! : names[pick(names.length)]!;
      story.push(name);
      await steps[name]!();
      await check(story.join(' > '));
    }
    await handle!.stop();
    handle = null;
    await redis.del(backlogKey(userId));
    await dbm.db.delete(dbm.users).where(eq(dbm.users.id, userId));
  }
}, 400_000);

it('both readers of the settings agree', () => {
  for (const settings of [
    {},
    { WA_TRANSPORT: ' Evolution ', EVOLUTION_API_URL: ' http://e ', EVOLUTION_API_KEY: 'k' },
    { WA_TRANSPORT: 'meta-cloud', WA_META_ACCESS_TOKEN: ' ', WA_META_PHONE_NUMBER_ID: '1' },
    { WA_TRANSPORT: 'meta-cloud', WA_META_ACCESS_TOKEN: 't', WA_META_DISPLAY_PHONE_NUMBER: '+1' },
    { WA_TRANSPORT: 'FAKE' },
    { WA_TRANSPORT: 'kapso' },
    { WA_TRANSPORT: '' },
  ]) {
    const mine = dbm.whatsappServerOf(settings);
    const theirs = resolveMessagingConfig(settings) as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(mine)) {
      expect(theirs[key] || null, `${JSON.stringify(settings)} ${key}`).toBe(value);
    }
  }
});

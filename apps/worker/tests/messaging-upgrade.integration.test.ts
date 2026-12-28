/**
 * An install that works on v1.4.0 keeps working after the upgrade with nobody
 * touching it. The rows are every one that the operations of v1.4.0 can leave
 * behind, in any order; each operation below writes what its code wrote.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { inArray } from 'drizzle-orm';
import IORedis from 'ioredis';
import { publishAgentMessage } from '@reeltor/scheduling';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

const mails = vi.hoisted(() => [] as string[]);
vi.mock('@reeltor/storage-notify/notify', async (original) => ({
  ...(await original<object>()),
  notifyEscalation: async (mail: { to: string }) => {
    mails.push(mail.to);
    return { sent: true };
  },
}));

type Phone = 'A' | 'B';
interface Row {
  phoneNumberId: 'own' | 'instance' | null;
  displayPhoneNumber: Phone | null;
  workJid: Phone | 'instance' | null;
  connectionType: 'coexistence' | 'meta-cloud' | 'evolution';
  connected: boolean;
  reason: 'manual_disconnect' | '401' | null;
}
interface World {
  row: Row | null;
  /** The phone that is linked in Evolution, whatever the row says. */
  linked: Phone | null;
}
const EMPTY: Row = {
  phoneNumberId: null,
  displayPhoneNumber: null,
  workJid: null,
  connectionType: 'coexistence',
  connected: false,
  reason: null,
};
const write = (w: World, set: Partial<Row>, linked = w.linked): World => ({
  row: { ...(w.row ?? EMPTY), ...set },
  linked,
});
const v140: Record<string, (w: World) => World> = {
  // api/whatsapp/connect, meta-cloud
  'connect Meta': (w) =>
    write(w, {
      phoneNumberId: 'own', displayPhoneNumber: 'A', workJid: 'A',
      connectionType: 'meta-cloud', connected: true, reason: null,
    }),
  // api/whatsapp/connect, evolution
  'connect Evolution': (w) =>
    write(w, { phoneNumberId: 'instance', connectionType: 'evolution', reason: null }),
  // evolution/webhook > markWaConnected
  'scan A': (w) => write(w, { workJid: 'A', connected: true, reason: null }, 'A'),
  'scan B': (w) => write(w, { workJid: 'B', connected: true, reason: null }, 'B'),
  'scan, number not named': (w) =>
    write(w, { workJid: 'instance', connected: true, reason: null }, 'B'),
  // evolution/webhook > markWaDisconnected
  'logged out': (w) => write(w, { reason: '401' }, null),
  // The sidecar lost its connection for a while: it comes back by itself.
  'closed for a while': (w) => write(w, { reason: '401' }),
  // The webhook of the logout never arrived.
  'unlinked, nobody heard': (w) => ({ ...w, linked: null }),
  // api/whatsapp/disconnect, with and without a running worker
  disconnect: (w) => write(w, { reason: 'manual_disconnect' }, null),
  'disconnect, worker off': (w) => write(w, { reason: 'manual_disconnect' }),
  // From before v1.4.0, which cannot connect to Kapso any more.
  // provider-mutation: persistKapsoConnection, persistKapsoCustomer
  'connect Kapso': (w) =>
    w.row && w.row.connectionType !== 'coexistence'
      ? w
      : write(w, {
          phoneNumberId: 'own', displayPhoneNumber: 'A', workJid: 'A',
          connected: true, reason: null,
        }),
  'start with Kapso': (w) => write(w, {}),
};

const worlds = new Map<string, { world: World; story: string[] }>();
{
  const queue: Array<{ world: World; story: string[] }> = [
    { world: { row: null, linked: null }, story: [] },
  ];
  for (let at = queue.shift(); at; at = queue.shift()) {
    const key = JSON.stringify(at.world);
    if (worlds.has(key)) continue;
    worlds.set(key, at);
    for (const [name, step] of Object.entries(v140)) {
      queue.push({ world: step(at.world), story: [...at.story, name] });
    }
  }
}

/** Whether v1.4.0 answered buyers with it, on this transport. */
function workedBefore({ row, linked }: World, transport: string): boolean {
  if (row?.reason === 'manual_disconnect') return false;
  if (transport === 'meta-cloud') {
    // It started with any row, and sent from `phoneNumberId ?? the setting`.
    return row?.phoneNumberId !== 'instance';
  }
  const shownAsConnected = row !== null && row.workJid !== null && row.connected && !row.reason;
  const startedAtBoot = row !== null && row.displayPhoneNumber !== null;
  return linked !== null && (shownAsConnected || startedAtBoot);
}

const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
const silent = { info() {}, warn() {}, error() {}, debug() {} };
const run = Math.floor(1e5 + Math.random() * 9e5);
const SERVER_ID = `pn-server-${run}`;
let dbm: typeof import('@reeltor/db');
let runtime: typeof import('../src/messaging/runtime.js');
let redis: IORedis;
let handle: Awaited<ReturnType<typeof runtime.startMessagingModule>> | null = null;
let retry: () => Promise<void>;
let provider: 'up' | 'down' | 'starting';
let deferred = 0;
let sent: Array<{ from: string; to: string }> = [];

interface Agent {
  id: string;
  n: number;
  world: World;
  story: string;
}
const phoneOf = (agent: Agent, phone: Phone | 'me') =>
  `549${{ A: 1, B: 2, me: 3 }[phone]}${run}${String(agent.n).padStart(4, '0')}`;
const instanceOf = (agent: Agent) => `reeltor_${agent.id.slice(0, 8)}`;
let agents: Agent[] = [];
const created: string[] = [];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeAll(async () => {
  const globals = globalThis as { __reeltorDb__?: unknown; __reeltorPgClient__?: unknown };
  globals.__reeltorDb__ = undefined;
  globals.__reeltorPgClient__ = undefined;
  for (const [key, value] of Object.entries({
    EVOLUTION_API_URL: 'http://evolution.test',
    EVOLUTION_API_KEY: 'k',
    EVOLUTION_INSTANCE_PREFIX: 'reeltor',
    WA_META_ACCESS_TOKEN: 't',
    WA_META_PHONE_NUMBER_ID: SERVER_ID,
    WA_META_DISPLAY_PHONE_NUMBER: `+5494${run}0000`,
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

afterEach(async () => {
  await handle?.stop();
  handle = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (created.length > 0) {
    await dbm.db.delete(dbm.users).where(inArray(dbm.users.id, created.splice(0)));
  }
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await redis.quit();
});

function stubProviders(): void {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (provider === 'down') {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    }
    if (url.startsWith('https://graph.facebook.com/')) {
      if (init?.method !== 'POST') return json({});
      const { to } = JSON.parse(String(init.body)) as { to: string };
      sent.push({ from: /\/([^/]+)\/messages/.exec(url)![1]!, to });
      return json({ messages: [{ id: randomUUID() }] });
    }
    if (!url.startsWith('http://evolution.test')) throw new Error('no network');
    const name = /reeltor_[0-9a-f]{8}/.exec(url)?.[0];
    const agent = agents.find((a) => instanceOf(a) === name);
    const linked = agent?.world.linked;
    if (url.includes('/message/sendText/')) {
      if (!linked) return json({ message: 'Connection Closed' }, 500);
      sent.push({ from: name!, to: (JSON.parse(String(init?.body)) as { number: string }).number });
      return json({ key: { id: randomUUID() } });
    }
    if (url.includes('/instance/fetchInstances')) {
      return json([{ name, ownerJid: linked ? `${phoneOf(agent!, linked)}@s.whatsapp.net` : null }]);
    }
    if (url.includes('/instance/connectionState/')) {
      if (provider === 'starting') return json({ instance: { state: 'connecting' } });
      if (!linked && agent && agent.n % 2 === 0) {
        return json({ status: 404, response: { message: [`The "${name}" instance does not exist`] } }, 404);
      }
      return json({ instance: { state: linked ? 'open' : 'close' } });
    }
    if (url.includes('/instance/connect/')) {
      if (provider === 'starting') return json({ count: 0 });
      return json(linked ? { instance: { state: 'open' } } : { code: 'qr' });
    }
    return json({});
  });
  const realSetInterval = globalThis.setInterval;
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => Promise<void>, ms: number) => {
    if (ms === 60_000) retry = fn;
    return realSetInterval(fn, ms);
  }) as never);
}

async function install(): Promise<void> {
  agents = [...worlds.values()].map(({ world, story }, n) => ({
    id: randomUUID(), n, world, story: story.join(' > ') || 'nothing',
  }));
  created.push(...agents.map((a) => a.id));
  await dbm.db
    .insert(dbm.users)
    .values(agents.map((a) => ({ id: a.id, email: `${a.id}@test.local` })));
  await dbm.db.insert(dbm.agentProfile).values(
    agents.map((a) => ({
      userId: a.id, slug: `up-${a.id}`, displayName: 'Ana', timezone: 'UTC',
      personalWhatsappE164: `+${phoneOf(a, 'me')}`,
    })),
  );
  await dbm.db.insert(dbm.whatsappSessions).values(
    agents.flatMap((a) => {
      const { row } = a.world;
      if (!row) return [];
      const jid = row.workJid === 'instance' ? instanceOf(a) : row.workJid && phoneOf(a, row.workJid);
      return {
        userId: a.id,
        phoneNumberId: row.phoneNumberId && (row.phoneNumberId === 'own' ? `pn-${a.id}` : instanceOf(a)),
        displayPhoneNumber: row.displayPhoneNumber && `+${phoneOf(a, row.displayPhoneNumber)}`,
        workJid: jid && `${jid}@s.whatsapp.net`,
        connectionType: row.connectionType,
        lastConnectedAt: row.connected ? new Date(Date.now() - 86_400_000) : null,
        lastDisconnectReason: row.reason,
      };
    }),
  );
}

const usableNow = async () => {
  const pairings = await dbm.loadWhatsappPairings(agents.map((a) => a.id));
  return (a: Agent) => pairings.get(a.id)!;
};

async function expectEverythingWorks(transport: string): Promise<void> {
  const pairing = await usableNow();
  const working = agents.filter((a) => workedBefore(a.world, transport));
  expect(working.length).toBeGreaterThan(10);
  expect(working.filter((a) => !pairing(a).usable).map((a) => a.story)).toEqual([]);
  if (transport === 'evolution') {
    const wrong = agents.filter(
      (a) => pairing(a).usable && (!a.world.linked || pairing(a).ownJid !== `${phoneOf(a, a.world.linked)}@s.whatsapp.net`),
    );
    expect(wrong.map((a) => a.story)).toEqual([]);
  }
  for (const a of agents) {
    if (a.world.row?.reason === 'manual_disconnect') expect(pairing(a).usable, a.story).toBe(false);
  }
  sent = [];
  mails.length = 0;
  await vi.waitFor(async () => {
    const counts = await redis.pubsub('NUMSUB', ...working.map((a) => `wa:inbound:${a.id}`));
    const deaf = working.filter((_, i) => Number(counts[i * 2 + 1]) !== 1);
    expect(deaf.map((a) => a.story)).toEqual([]);
  }, 10_000);
  for (const a of working) await publishAgentMessage(redis, a.id, 'Buen día');
  await vi.waitFor(() => expect(sent.length + mails.length).toBe(working.length), 20_000);
  const byPhone = new Map(sent.map((m) => [m.to, m.from]));
  for (const a of working) {
    const from =
      transport === 'evolution'
        ? instanceOf(a)
        : a.world.row?.phoneNumberId === 'own' ? `pn-${a.id}` : SERVER_ID;
    expect(byPhone.get(phoneOf(a, 'me')), a.story).toBe(from);
  }
}

const start = async (transport: string) => {
  vi.stubEnv('WA_TRANSPORT', transport);
  stubProviders();
  handle = await runtime.startMessagingModule({
    redisUrl,
    logger: silent as never,
    // The queue tries again what came just before the connection was ready.
    enqueueDeferredEscalation: async ({ userId, summary }: { userId: string; summary: string }) => {
      deferred += 1;
      setTimeout(() => void publishAgentMessage(redis, userId, summary), 250);
    },
    skipSettingsSubscription: true,
  });
};

it.each(['evolution', 'meta-cloud'])('whatever worked on v1.4.0 with %s still does', async (transport) => {
  provider = 'up';
  await install();
  await start(transport);
  await expectEverythingWorks(transport);
}, 110_000);

it.each(['down', 'starting'] as const)('also when Evolution is %s at first', async (state) => {
  provider = state;
  await install();
  const before = await usableNowOn('evolution');
  await start('evolution');
  await retry();
  // No answer is no news.
  const pairing = await usableNow();
  expect(agents.filter((a) => pairing(a).usable !== before(a).usable).map((a) => a.story)).toEqual([]);
  provider = 'up';
  await retry();
  await expectEverythingWorks('evolution');
}, 110_000);

async function usableNowOn(transport: string) {
  vi.stubEnv('WA_TRANSPORT', transport);
  return usableNow();
}

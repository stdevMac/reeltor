/** Agents the worker did not know when it started, and phones paired before it did. */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { desc, eq, inArray } from 'drizzle-orm';
import IORedis from 'ioredis';
import { backlogKey, eventsChannel, WaControlPublisher, WaInboundPublisher } from '@reeltor/messaging';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

/** Emails to agents, by address. */
const emails: Array<{ to: string; text: string }> = [];
vi.mock('@reeltor/storage-notify/notify', async (original) => ({
  ...(await original<object>()),
  notifyEscalation: async (mail: { to: string; said: string | null; note?: string | null }) => {
    if (mailDown) throw new Error('smtp down');
    emails.push({ to: mail.to, text: [mail.said, mail.note].filter(Boolean).join('\n') });
    return { sent: true };
  },
  notifyViewingNotice: async (mail: { to: string; kind: string; undelivered?: string }) => {
    if (mailDown) throw new Error('smtp down');
    emails.push({ to: mail.to, text: mail.undelivered ?? mail.kind });
    return { sent: true };
  },
}));
let mailDown = false;
/** What Evolution answers instead of taking a text to this number. */
let answer: (to: string) => Response | Promise<Response> | undefined;
/** Whether the phone of the instance is linked. */
let phoneState = 'open';

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
const silent = { info() {}, warn() {}, error() {}, debug() {} };
const number = () => `54911${Math.floor(1e7 + Math.random() * 9e7)}`;
let dbm: typeof import('@reeltor/db');
let runtime: typeof import('../src/messaging/runtime.js');
let redis: IORedis;
let handle: Awaited<ReturnType<typeof runtime.startMessagingModule>> | null = null;
/** What left through the Evolution API: from whose phone, to whom. */
let sent: Array<{ instance: string; to: string; text: string }> = [];
const users: string[] = [];
const orgs: string[] = [];

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
  });
const instanceOf = (userId: string) => `reeltor_${userId.slice(0, 8)}`;

beforeAll(async () => {
  const globals = globalThis as { __reeltorDb__?: unknown; __reeltorPgClient__?: unknown };
  globals.__reeltorDb__ = undefined;
  globals.__reeltorPgClient__ = undefined;
  for (const [key, value] of Object.entries({
    WA_TRANSPORT: 'evolution',
    EVOLUTION_API_URL: 'http://evolution.test',
    EVOLUTION_API_KEY: 'k',
    EVOLUTION_INSTANCE_PREFIX: 'reeltor',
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
  sent = [];
  emails.length = 0;
  mailDown = false;
  answer = () => undefined;
  phoneState = 'open';
  // Nothing in this test may reach the network.
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith('http://evolution.test')) throw new Error('no network');
    if (url.includes('/message/sendText/')) {
      const body = JSON.parse(String(init?.body)) as { number: string; text: string };
      const instead = await answer(body.number);
      if (instead) return instead;
      sent.push({ instance: url.split('/').pop()!, to: body.number, text: body.text });
      return json({ key: { id: randomUUID() } });
    }
    return json({ instance: { state: phoneState } });
  });
});

afterEach(async () => {
  await handle?.stop();
  handle = null;
  vi.unstubAllGlobals();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await redis.del(...users.map(backlogKey));
  await redis.quit();
  for (const id of orgs) {
    await dbm.db.delete(dbm.leads).where(eq(dbm.leads.orgId, id));
    await dbm.db.delete(dbm.conversations).where(eq(dbm.conversations.orgId, id));
  }
  await dbm.db.delete(dbm.users).where(inArray(dbm.users.id, users));
  if (orgs.length) {
    await dbm.db.delete(dbm.organizations).where(inArray(dbm.organizations.id, orgs));
  }
});

async function seedUser(withProfile = true): Promise<string> {
  const id = randomUUID();
  users.push(id);
  await dbm.db.insert(dbm.users).values({ id, email: `${id}@test.local`, name: 'Ana' });
  if (withProfile) {
    await dbm.db
      .insert(dbm.agentProfile)
      .values({ userId: id, slug: `od-${id}`, displayName: 'Ana', timezone: 'UTC' });
  }
  return id;
}

/** What POST /api/whatsapp/connect and then the Evolution webhook store. */
async function pair(userId: string): Promise<void> {
  await dbm.db.insert(dbm.whatsappSessions).values({
    userId,
    phoneNumberId: instanceOf(userId),
    connectionType: 'evolution',
    lastDisconnectReason: null,
  });
  await dbm.markWaConnected(userId, `${number()}@s.whatsapp.net`, 'evolution');
}

async function givePersonalNumber(userId: string): Promise<string> {
  const personal = number();
  await dbm.db
    .update(dbm.agentProfile)
    .set({ personalWhatsappE164: `+${personal}` })
    .where(eq(dbm.agentProfile.userId, userId));
  return personal;
}

const start = async () => {
  handle = await runtime.startMessagingModule({
    redisUrl,
    logger: silent as never,
    enqueueDeferredEscalation: async () => {},
    skipSettingsSubscription: true,
  });
};

const write = (userId: string, phone: string, text: string) =>
  new WaInboundPublisher(redis).publishInbound(userId, {
    fromE164: `+${phone}`,
    fromName: 'Carla',
    text,
    providerMessageId: randomUUID(),
    nonTextKind: null,
    timestampMs: Date.now(),
    media: null,
    channel: 'whatsapp',
  });

const threadsOf = (phone: string) =>
  dbm.db
    .select()
    .from(dbm.conversations)
    .where(eq(dbm.conversations.buyerJid, `${phone}@s.whatsapp.net`));

const toBuyer = (phone: string) => sent.filter((m) => m.to.startsWith(phone));

it('a paired Evolution phone works again after a restart', async () => {
  const ana = await seedUser();
  await pair(ana);
  const buyer = number();
  await start();
  expect(await write(ana, buyer, 'Quiero hablar con una persona')).toBeGreaterThan(0);
  await vi.waitFor(() => expect(toBuyer(buyer)).toHaveLength(1), 15_000);
  expect(toBuyer(buyer)[0]!.instance).toBe(instanceOf(ana));
  expect((await threadsOf(buyer))[0]!.mode).toBe('awaiting_agent');

  // And after saving any setting.
  await handle!.reload();
  expect(await write(ana, buyer, '¿Hay alguien?')).toBeGreaterThan(0);
});

it('a phone that was logged out stays off until it is paired again', async () => {
  const ana = await seedUser();
  await pair(ana);
  await dbm.markWaDisconnected(ana, 'logged_out');
  phoneState = 'close';
  await start();
  expect(await write(ana, number(), 'Hola')).toBe(0);
});

it('serves the buyers of somebody who joined after the start, without a number', async () => {
  const ana = await seedUser();
  await pair(ana);
  const boss = await seedUser();
  const { org } = await dbm.createOrganization({ ownerUserId: boss, name: 'Equipo' });
  orgs.push(org.id);
  await dbm.db.insert(dbm.orgMembers).values({ orgId: org.id, userId: ana, role: 'agent' });
  await dbm.db.update(dbm.users).set({ activeOrgId: org.id }).where(eq(dbm.users.id, ana));
  await start();

  const beto = await seedUser(false);
  await dbm.db.insert(dbm.orgMembers).values({ orgId: org.id, userId: beto, role: 'agent' });
  // Beto has the team open nowhere: Personal is still selected.
  const buyer = number();
  const [thread] = await dbm.db
    .insert(dbm.conversations)
    .values({
      userId: ana,
      orgId: org.id,
      buyerJid: `${buyer}@s.whatsapp.net`,
      lastMessageAt: new Date(),
    })
    .returning();
  const [lead] = await dbm.db
    .insert(dbm.leads)
    .values({
      userId: ana,
      orgId: org.id,
      buyerJid: thread!.buyerJid,
      conversationId: thread!.id,
    })
    .returning();
  await dbm.reassignLead({ orgId: org.id, leadId: lead!.id, toUserId: beto });

  await write(ana, buyer, 'Quiero hablar con una persona');
  await vi.waitFor(() => expect(toBuyer(buyer)).toHaveLength(1), 15_000);
  let [now] = await threadsOf(buyer);
  expect(await threadsOf(buyer)).toHaveLength(1);
  expect(now).toMatchObject({ userId: beto, orgId: org.id, mode: 'awaiting_agent' });

  // What the queue runs when Beto answers in the inbox.
  const [message] = await dbm.db
    .insert(dbm.messages)
    .values({ conversationId: thread!.id, direction: 'out', bodyText: 'Soy Beto' })
    .returning();
  await handle!.deliverWaOutbound({
    userId: beto,
    orgId: org.id,
    command: {
      kind: 'agent_reply',
      buyerJid: thread!.buyerJid,
      text: 'Soy Beto',
      conversationId: thread!.id,
      listingId: null,
      messageId: message!.id,
    },
  });
  expect(toBuyer(buyer).at(-1)).toMatchObject({ instance: instanceOf(ana), text: 'Soy Beto' });

  // And when they give the thread back to the AI with a question open.
  await dbm.db
    .update(dbm.conversations)
    .set({ mode: 'taken_over' })
    .where(eq(dbm.conversations.id, thread!.id));
  await write(ana, buyer, 'Quiero hablar con una persona otra vez');
  await vi.waitFor(async () => {
    const [last] = await dbm.db
      .select()
      .from(dbm.messages)
      .where(eq(dbm.messages.conversationId, thread!.id))
      .orderBy(desc(dbm.messages.createdAt))
      .limit(1);
    expect(last!.bodyText).toContain('otra vez');
  }, 10_000);
  await dbm.db
    .update(dbm.conversations)
    .set({ mode: 'auto' })
    .where(eq(dbm.conversations.id, thread!.id));
  const before = toBuyer(buyer).length;
  await handle!.deliverThreadResume({
    command: { conversationId: thread!.id, buyerJid: thread!.buyerJid },
    userId: beto,
    orgId: org.id,
  } as never);
  await vi.waitFor(() => expect(toBuyer(buyer)).toHaveLength(before + 1), 15_000);

  await write(ana, buyer, 'STOP');
  await vi.waitFor(async () => {
    [now] = await threadsOf(buyer);
    expect(now!.mode).toBe('opted_out');
  }, 10_000);
  expect(await threadsOf(buyer)).toHaveLength(1);
}, 60_000);

describe('a notice to the agent about a visit', () => {
  /** The row the producers write, as the queue hands it over. */
  async function notice(userId: string, kind: string, ownEmail = false) {
    const startAt = new Date(Date.now() + 3_600_000);
    const [viewing] = await dbm.db
      .insert(dbm.viewings)
      .values({
        userId,
        buyerName: 'Carla',
        startAt,
        endAt: new Date(startAt.getTime() + 1_800_000),
        status: 'confirmed',
        source: 'whatsapp_ai',
      })
      .returning();
    const viewingId = viewing!.id;
    const deliveryKey = `test-notice_${viewingId}`;
    const personal = await givePersonalNumber(userId);
    const notification = {
      kind,
      userId,
      viewingId,
      buyerName: 'Carla',
      startAtIso: startAt.toISOString(),
      listingLabel: 'San Telmo',
      agentPersonalJid: `${personal}@s.whatsapp.net`,
      inboxUrl: 'https://example.com',
      agentTimezone: 'UTC',
      locale: 'es-AR',
    };
    await dbm.db.insert(dbm.jobOutbox).values({
      topic: 'viewing-notification',
      dedupeKey: deliveryKey,
      // As published, so that no other test picks it up.
      status: 'published',
      availableAt: new Date(),
      payload: { notification, ...(ownEmail ? { email: { to: 'x' } } : {}) },
    });
    return {
      personal,
      run: () =>
        handle!.deliverViewingNotification({
          notification: { ...notification, deliveryKey },
          emailedSeparately: ownEmail,
        } as never),
      done: () => dbm.db.delete(dbm.jobOutbox).where(eq(dbm.jobOutbox.dedupeKey, deliveryKey)),
    };
  }

  type Case = { before?: 'unpaired' | 'logged_out'; later?: true; whatsapp: boolean };
  const cases: Record<string, Case> = {
    'WhatsApp works': { whatsapp: true },
    'no phone': { before: 'unpaired', whatsapp: false },
    'logged out before the start': { before: 'logged_out', whatsapp: false },
    'logged out while the worker runs': { later: true, whatsapp: false },
  };
  const EMAIL_KINDS: Record<string, string> = {
    agent_new_request: 'request',
    agent_reminder: 'reminder',
    agent_outcome_prompt: 'outcome',
  };
  const kinds = Object.keys(EMAIL_KINDS);

  it.each(
    Object.entries(cases).flatMap(([name, c]) => kinds.map((kind) => [name, kind, c] as const)),
  )('goes out once, by one channel: %s, %s', async (_name, kind, { before, later, whatsapp }) => {
    const ana = await seedUser();
    if (before !== 'unpaired') await pair(ana);
    if (before === 'logged_out') {
      await dbm.markWaDisconnected(ana, 'logged_out');
      phoneState = 'close';
    }
    await start();
    if (later) await dbm.markWaDisconnected(ana, 'logged_out');
    const n = await notice(ana, kind);
    await n.run();
    // The queue repeats a job whose result it lost.
    await n.run();
    expect(toBuyer(n.personal)).toHaveLength(whatsapp ? 1 : 0);
    expect(emails).toEqual(
      whatsapp ? [] : [{ to: `${ana}@test.local`, text: EMAIL_KINDS[kind] }],
    );
    await n.done();
  }, 30_000);

  it('is not emailed again when the request has an email of its own', async () => {
    const ana = await seedUser();
    await start();
    const n = await notice(ana, 'agent_new_request', true);
    await n.run();
    expect(emails).toEqual([]);
    expect(sent).toEqual([]);
    await n.done();
  });

  it('is retried while the email fails too', async () => {
    const ana = await seedUser();
    await start();
    const n = await notice(ana, 'agent_reminder');
    mailDown = true;
    await expect(n.run()).rejects.toThrow('smtp down');
    mailDown = false;
    await n.run();
    await n.run();
    expect(emails).toHaveLength(1);
    await n.done();
  });

  const REFUSED = () => new Response('{"message":"bad number"}', { status: 400 });
  const outcomes: Array<[string, () => Response | Promise<Response>, number]> = [
    ['refused', REFUSED, 1],
    // Not sent again, but it may not have arrived.
    ['a server error, so it may have arrived', () => new Response('', { status: 502 }), 1],
    [
      'the connection breaks, so it may have arrived',
      () => Promise.reject(new TypeError('fetch failed')),
      1,
    ],
  ];
  it.each(outcomes)('WhatsApp fails: %s', async (_name, response, mails) => {
    const ana = await seedUser();
    await pair(ana);
    await start();
    const n = await notice(ana, 'agent_reminder');
    answer = response;
    await n.run().catch(() => {});
    answer = () => undefined;
    await n.run();
    expect(emails).toHaveLength(mails);
    expect(sent).toEqual([]);
    await n.done();
  });

  it('goes to the number the agent has now, not the one of when it was queued', async () => {
    const ana = await seedUser();
    await pair(ana);
    await start();
    const n = await notice(ana, 'agent_reminder');
    const now = await givePersonalNumber(ana);
    await n.run();
    expect(sent.map((m) => m.to)).toEqual([now]);
    await n.done();
  });
});

describe('a notice to the buyer about a visit', () => {
  async function decision(userId: string, buyerJid: string) {
    const startAt = new Date(Date.now() + 86_400_000);
    const [thread] = await dbm.db
      .insert(dbm.conversations)
      .values({ userId, buyerJid, lastMessageAt: new Date() })
      .returning();
    const [viewing] = await dbm.db
      .insert(dbm.viewings)
      .values({
        userId,
        conversationId: thread!.id,
        buyerJid,
        startAt,
        endAt: new Date(startAt.getTime() + 1_800_000),
        status: 'confirmed',
        source: 'whatsapp_ai',
      })
      .returning();
    return {
      notification: {
        kind: 'buyer_decision',
        decision: 'confirmed',
        userId,
        viewingId: viewing!.id,
        conversationId: thread!.id,
        buyerJid,
        buyerLocale: 'es-AR',
        startAtIso: startAt.toISOString(),
        listingId: null,
        listingLabel: 'San Telmo',
        agentTimezone: 'UTC',
        locale: 'es-AR',
      },
    } as never;
  }

  it.each([
    ['the agent has WhatsApp', true],
    ['the agent has no number', false],
  ])('is passed on to the agent when WhatsApp refuses it: %s', async (_name, reachable) => {
    const ana = await seedUser();
    await pair(ana);
    const personal = reachable ? await givePersonalNumber(ana) : null;
    await start();
    const buyer = number();
    answer = (to) => (to === buyer ? new Response('{}', { status: 400 }) : undefined);
    await handle!.deliverViewingNotification(await decision(ana, `${buyer}@s.whatsapp.net`));
    const told = reachable ? sent.filter((m) => m.to === personal) : emails;
    expect(told).toHaveLength(1);
    expect(told[0]!.text).toContain('¡Confirmado!');
    expect(sent.length + emails.length).toBe(1);
  });

  it('is retried when it did not go out, and the agent is told at the end', async () => {
    const ana = await seedUser();
    await pair(ana);
    await start();
    const buyer = number();
    answer = () => new Response('{}', { status: 429 });
    const job = await decision(ana, `${buyer}@s.whatsapp.net`);
    await expect(handle!.deliverViewingNotification(job)).rejects.toThrow();
    expect(emails).toEqual([]);
    await handle!.giveUpViewingNotification(job);
    expect(emails).toEqual([
      { to: `${ana}@test.local`, text: expect.stringContaining('¡Confirmado!') },
    ]);
  }, 20_000);

  it('for Telegram never leaves through WhatsApp', async () => {
    const ana = await seedUser();
    await pair(ana);
    await start();
    await handle!.deliverViewingNotification(await decision(ana, `tg:${number()}`));
    expect(sent).toEqual([]);
    expect(emails).toHaveLength(1);
  });
});

it('uses what the agent saves in the browser from the next message on', async () => {
  const ana = await seedUser();
  await pair(ana);
  const before = await givePersonalNumber(ana);
  await start();
  const buyer = number();
  await write(ana, buyer, 'Quiero hablar con una persona');
  await vi.waitFor(() => expect(sent.some((m) => m.to === before)).toBe(true), 15_000);

  const after = await givePersonalNumber(ana);
  await dbm.db
    .update(dbm.agentProfile)
    .set({ languages: ['pt-BR'] })
    .where(eq(dbm.agentProfile.userId, ana));
  await write(ana, after, 'Te llamo hoy');
  await vi.waitFor(() => expect(toBuyer(buyer).at(-1)!.text).toBe('Te llamo hoy\n— Ana'), 15_000);
  // The new phone is nobody's buyer, and the old one is not the agent any more.
  expect(await threadsOf(after)).toEqual([]);
  await write(ana, after, '/help');
  await vi.waitFor(() => expect(sent.at(-1)!.to).toBe(after), 15_000);
  expect(sent.at(-1)!.text).toContain('assuma o chat');

  // The answer to "did they come?" as well.
  const startAt = new Date(Date.now() - 3_600_000);
  const [viewing] = await dbm.db
    .insert(dbm.viewings)
    .values({
      userId: ana,
      startAt,
      endAt: new Date(),
      status: 'confirmed',
      source: 'public_page',
      outcomePromptedAt: new Date(),
    })
    .returning();
  const again = await givePersonalNumber(ana);
  await write(ana, again, '1');
  await vi.waitFor(async () => {
    const [row] = await dbm.db
      .select()
      .from(dbm.viewings)
      .where(eq(dbm.viewings.id, viewing!.id));
    expect(row!.outcome).toBe('attended');
  }, 15_000);
  expect(await threadsOf(again)).toEqual([]);
}, 60_000);

it('Connect does not report a phone as linked before it is', async () => {
  const ana = await seedUser();
  phoneState = 'connecting';
  await dbm.db.insert(dbm.whatsappSessions).values({
    userId: ana,
    phoneNumberId: instanceOf(ana),
    connectionType: 'evolution',
  });
  await start();
  const events: Array<{ state?: string }> = [];
  const sub = new IORedis(redisUrl);
  await sub.subscribe(eventsChannel(ana));
  sub.on('message', (_channel, raw: string) => events.push(JSON.parse(raw)));
  const connect = () =>
    new WaControlPublisher(redis).publishCommand(ana, { kind: 'connect' });
  const paired = async () => (await dbm.loadWhatsappPairing(ana)).usable;
  await connect();
  await vi.waitFor(() => expect(events.map((e) => e.state)).toContain('connecting'), 10_000);
  expect(events.map((e) => e.state)).not.toContain('open');
  expect(await paired()).toBe(false);

  phoneState = 'open';
  await connect();
  await vi.waitFor(() => expect(events.map((e) => e.state)).toContain('open'), 10_000);
  await vi.waitFor(async () => expect(await paired()).toBe(true), 10_000);
  await sub.quit();
}, 30_000);

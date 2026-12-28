/** A buyer's thread goes to a teammate: who answers, from which number. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { FakeTransport } from '@reeltor/messaging';
import type { ViewingNotification } from '@reeltor/scheduling';
import type { Engine } from '../src/messaging/engine';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

let dbm: typeof import('@reeltor/db');
let composition: typeof import('../src/messaging/composition');
let transportModule: typeof import('../src/messaging/thread-transport');
let holderModule: typeof import('../src/messaging/thread-holder');
let recorderModule: typeof import('../src/messaging/message-recorder');
let senders: typeof import('../src/messaging/viewing-buyer-sender');
let webChat: typeof import('../src/messaging/viewing-web-chat');
let alerts: typeof import('../src/messaging/agent-alerts');

beforeAll(async () => {
  const globals = globalThis as { __reeltorDb__?: unknown; __reeltorPgClient__?: unknown };
  globals.__reeltorDb__ = undefined;
  globals.__reeltorPgClient__ = undefined;
  vi.stubEnv('WA_TRANSPORT', 'evolution');
  vi.stubEnv('EVOLUTION_API_URL', 'http://evolution.test');
  vi.stubEnv('EVOLUTION_API_KEY', 'k');
  vi.resetModules();
  dbm = await import('@reeltor/db');
  composition = await import('../src/messaging/composition');
  transportModule = await import('../src/messaging/thread-transport');
  holderModule = await import('../src/messaging/thread-holder');
  recorderModule = await import('../src/messaging/message-recorder');
  senders = await import('../src/messaging/viewing-buyer-sender');
  webChat = await import('../src/messaging/viewing-web-chat');
  alerts = await import('../src/messaging/agent-alerts');
});

const phone = () =>
  `54911${Math.floor(1e8 + Math.random() * 9e8)}@s.whatsapp.net`;
const created = { orgs: [] as string[], users: [] as string[] };

interface Agent {
  id: string;
  work: string;
  personal: string;
  transport: FakeTransport;
  engine: Engine;
  emails: string[];
}
let orgId: string;
let ana: Agent;
let beto: Agent;
let buyer: string;
let listingId: string;
/** What the engines and senders of the runtime share. */
let routing: ReturnType<typeof transportModule.createThreadRouting>;
const errors: unknown[] = [];

async function seedAgent(name: string, connected = true): Promise<Agent> {
  const id = randomUUID();
  created.users.push(id);
  const work = phone();
  await dbm.db.insert(dbm.users).values({ id, email: `${id}@test.local`, name });
  await dbm.db.insert(dbm.agentProfile).values({
    userId: id,
    slug: `ho-${id}`,
    displayName: name,
    timezone: 'UTC',
  });
  if (connected) await dbm.markWaConnected(id, work, 'evolution');
  const transport = new FakeTransport({ ownJid: work });
  await transport.connect();
  return {
    id,
    work,
    personal: phone(),
    transport,
    engine: null as never,
    emails: [],
  };
}

beforeEach(async () => {
  errors.length = 0;
  const boss = await seedAgent('Jefa');
  ana = await seedAgent('Ana');
  beto = await seedAgent('Beto');
  const { org } = await dbm.createOrganization({ ownerUserId: boss.id, name: 'Equipo' });
  orgId = org.id;
  created.orgs.push(orgId);
  await dbm.db.insert(dbm.orgMembers).values([
    { orgId, userId: ana.id, role: 'agent' },
    { orgId, userId: beto.id, role: 'agent' },
  ]);
  await dbm.db
    .update(dbm.users)
    .set({ activeOrgId: orgId })
    .where(inArray(dbm.users.id, [ana.id, beto.id]));
  const [listing] = await dbm.db
    .insert(dbm.listings)
    .values({
      userId: ana.id,
      orgId,
      slug: `l-${randomUUID()}`,
      addressFull: 'Defensa 100',
      addressPublicPart: 'San Telmo',
      status: 'active',
      isPublished: true,
      beds: 3,
    })
    .returning();
  listingId = listing!.id;
  buyer = phone();

  const agents = [ana, beto];
  routing = transportModule.createThreadRouting({
    transportOf: async (id) => agents.find((a) => a.id === id)?.transport ?? null,
    personalJidOf: async (id) => agents.find((a) => a.id === id)?.personal,
  });
  for (const agent of agents) {
    agent.engine = buildEngine(agent, agents);
    agent.engine.attach();
  }
});

function buildEngine(agent: Agent, agents: Agent[]): Engine {
  const engine = composition.buildAgentEngine({
    userId: agent.id,
    agentLocale: 'es-AR',
    agentWorkOwnJid: agent.work,
    agentPersonalJid: agent.personal,
    transport: transportModule.createThreadTransport(
      () => agent.transport,
      (peer) => routing.forPeer(agent.id, peer),
    ),
    engineOf: async (id) => agents.find((a) => a.id === id)?.engine ?? null,
    llm: null,
    onError: (err) => errors.push(err),
  });
  // No human pace here: it adds seconds to every reply.
  (engine as unknown as { opts: { jitter: unknown } }).opts.jitter = undefined;
  return engine;
}

afterAll(async () => {
  vi.unstubAllEnvs();
  for (const id of created.orgs) {
    await dbm.db.delete(dbm.viewings).where(eq(dbm.viewings.orgId, id));
    await dbm.db.delete(dbm.leads).where(eq(dbm.leads.orgId, id));
    await dbm.db.delete(dbm.conversations).where(eq(dbm.conversations.orgId, id));
    await dbm.db.delete(dbm.listings).where(eq(dbm.listings.orgId, id));
  }
  await dbm.db.delete(dbm.users).where(inArray(dbm.users.id, created.users));
  await dbm.db.delete(dbm.organizations).where(inArray(dbm.organizations.id, created.orgs));
});

const write = (to: Agent, text: string, extra: object = {}) =>
  to.transport.emitIncoming({
    fromJid: buyer,
    fromName: 'Carla',
    text,
    timestamp: new Date(),
    providerMessageId: randomUUID(),
    isGroup: false,
    isBroadcast: false,
    isFromMe: false,
    ...extra,
  } as never);
const settle = async () => {
  do await Promise.all([ana.engine.drain(), beto.engine.drain()]);
  while (!ana.engine.idle || !beto.engine.idle);
};
const sentTo = (agent: Agent, jid = buyer) =>
  agent.transport.sent.filter((m) => m.jid === jid).map((m) => m.text);
const threads = () =>
  dbm.db.select().from(dbm.conversations).where(eq(dbm.conversations.orgId, orgId));
const transcript = async () => {
  const [thread] = await threads();
  return dbm.db
    .select()
    .from(dbm.messages)
    .where(eq(dbm.messages.conversationId, thread!.id))
    .orderBy(dbm.messages.createdAt);
};
/** The buyer asks Ana about her listing, and has a lead. */
async function meetAna() {
  const [{ slug }] = (await dbm.db
    .select({ slug: dbm.listings.slug })
    .from(dbm.listings)
    .where(eq(dbm.listings.id, listingId))) as [{ slug: string }];
  await write(ana, `Hola, ¿sigue disponible? [#${slug}]`);
  await settle();
  const [thread] = await threads();
  const [known] = await dbm.db
    .select()
    .from(dbm.leads)
    .where(eq(dbm.leads.orgId, orgId));
  const [lead] = known
    ? [known]
    : await dbm.db
        .insert(dbm.leads)
        .values({ userId: ana.id, orgId, buyerJid: buyer, conversationId: thread!.id })
        .returning();
  // Whatever the assistant did with the first question, start with a calm thread.
  await dbm.db
    .update(dbm.conversations)
    .set({ mode: 'auto', replyToken: null })
    .where(eq(dbm.conversations.id, thread!.id));
  ana.transport.sent.length = 0;
  return { threadId: thread!.id, leadId: lead!.id };
}

const handOvers = {
  assign: async ({ leadId }: { leadId: string }) =>
    dbm.reassignLead({ orgId, leadId, toUserId: beto.id }),
  'listing reassigned': async () =>
    dbm.reassignListing({ orgId, listingId, toUserId: beto.id }),
};

describe.each(Object.entries(handOvers))('after a hand-over: %s', (_kind, handOver) => {
  it('the new agent answers a buyer who writes to the old number, from there', async () => {
    await handOver(await meetAna());
    await write(ana, '¿Cuántos ambientes tiene?');
    await settle();

    const all = await threads();
    expect(all.map((t) => t.userId)).toEqual([beto.id]);
    expect(all[0]!.listingId).toBe(listingId);
    expect(sentTo(ana).length).toBeGreaterThan(0);
    expect(sentTo(beto)).toEqual([]);
    // Asked once, answered once, and nothing went to the previous agent.
    const inbound = (await transcript()).filter((m) => m.direction === 'in');
    expect(inbound).toHaveLength(2);
    expect(inbound[1]!.aiMeta?.receivedBy).toBe(ana.id);
    expect(sentTo(ana, ana.personal)).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('the alert goes to the new agent, whose answer leaves from the old number', async () => {
    const met = await meetAna();
    await handOver(met);
    await write(ana, 'Quiero hablar con una persona');
    await settle();
    const [thread] = await threads();
    expect(thread!.mode).toBe('awaiting_agent');
    expect(sentTo(beto, beto.personal)).toHaveLength(1);
    expect(sentTo(ana, ana.personal)).toEqual([]);

    const before = sentTo(ana).length;
    await beto.transport.emitIncoming({
      fromJid: beto.personal,
      fromName: 'Beto',
      text: `#${thread!.replyToken} Te llamo en diez minutos`,
      timestamp: new Date(),
      providerMessageId: randomUUID(),
      isGroup: false,
      isBroadcast: false,
      isFromMe: false,
    } as never);
    await settle();
    const answers = sentTo(ana).slice(before);
    expect(answers).toHaveLength(1);
    expect(answers[0]).toContain('Te llamo en diez minutos');
    expect(sentTo(beto)).toEqual([]);
  });

  it('honours a STOP that arrives at the old number', async () => {
    await handOver(await meetAna());
    await write(ana, 'STOP');
    await settle();
    expect((await threads())[0]!.mode).toBe('opted_out');
    expect(sentTo(ana)).toHaveLength(1);
  });
});

it('answers a new number of a known buyer from that number', async () => {
  const met = await meetAna();
  await handOvers.assign(met);
  await write(beto, '¿Aceptan mascotas?');
  await settle();
  expect(await threads()).toHaveLength(1);
  expect(sentTo(beto).length).toBeGreaterThan(0);
  expect(sentTo(ana)).toEqual([]);
  expect(await routing.forConversation(met.threadId, buyer)).toBe(beto.transport);
});

it('does not lose or repeat a question when the thread moves before the answer', async () => {
  const met = await meetAna();
  // The runtime waits a moment for more messages; the hand-over lands there.
  const recorder = new recorderModule.DrizzleMessageRecorder(ana.id);
  await handOvers.assign(met);
  await recorder.recordInbound(buyer, '¿Tiene balcón?', 'late-1');
  const engine = ana.engine as unknown as {
    respondInOrder(jid: string, bubbles: unknown[]): Promise<void>;
  };
  await engine.respondInOrder(buyer, [
    { buyerName: null, ownWords: '¿Tiene balcón?', text: '¿Tiene balcón?', providerMessageId: 'late-1', unreadable: false, underCap: true },
  ]);
  await settle();
  const rows = await transcript();
  expect(rows.filter((m) => m.waMessageId === 'late-1')).toHaveLength(1);
  // One holding message or answer, and it is Beto who hears about it.
  expect(sentTo(ana)).toHaveLength(1);
  expect(sentTo(ana, ana.personal)).toEqual([]);
  expect((await threads()).map((t) => t.userId)).toEqual([beto.id]);
});

it('downloads a file with the number that got it', async () => {
  await handOvers.assign(await meetAna());
  const download = vi.fn(async () => ({ buffer: Buffer.alloc(0), mimeType: 'image/png' }));
  Object.assign(ana.transport, { downloadMedia: download });
  await write(ana, '[image]', {
    nonTextKind: 'image',
    media: { kind: 'image', url: null, mimeType: 'image/png', sizeBytes: 10, mediaId: 'file-1' },
  });
  await settle();
  expect(download).toHaveBeenCalledWith('file-1');
});

it('uses the new agent’s number while the old one is disconnected', async () => {
  const met = await meetAna();
  await handOvers.assign(met);
  expect(await routing.forConversation(met.threadId, buyer)).toBe(ana.transport);
  await dbm.markWaDisconnected(ana.id, 'logged_out');
  expect(await routing.forConversation(met.threadId, buyer)).toBe(beto.transport);
});

it('leaves nothing of the team on the number of an agent who left', async () => {
  const met = await meetAna();
  const [{ ownerUserId }] = (await dbm.db
    .select({ ownerUserId: dbm.organizations.ownerUserId })
    .from(dbm.organizations)
    .where(eq(dbm.organizations.id, orgId))) as [{ ownerUserId: string }];
  await dbm.offboardOrganizationMember({
    orgId,
    memberUserId: ana.id,
    actorUserId: ownerUserId,
    targetUserId: beto.id,
  });
  expect((await threads()).map((t) => t.userId)).toEqual([beto.id]);
  expect(await routing.forConversation(met.threadId, buyer)).toBe(beto.transport);

  await write(beto, 'Hola, ¿sigue disponible?');
  await settle();
  expect(await threads()).toHaveLength(1);
  expect(sentTo(beto).length).toBeGreaterThan(0);
  expect(sentTo(ana)).toEqual([]);
});

it('keeps buyers of other workspaces apart', async () => {
  await handOvers.assign(await meetAna());
  const stranger = await seedAgent('Otro');
  expect(
    await holderModule.locateThread(stranger.id, { buyerJid: buyer }),
  ).toBeNull();
});

it('sends a held alert to whoever has the thread by then', async () => {
  const met = await meetAna();
  await dbm.db
    .update(dbm.conversations)
    .set({ mode: 'awaiting_agent' })
    .where(eq(dbm.conversations.id, met.threadId));
  await handOvers.assign(met);
  const send = vi.fn(async (_alert: { userId: string }) => {});
  await alerts.deliverIfStillOpen(
    { userId: ana.id, summary: 'Carla espera', conversationId: met.threadId },
    send,
  );
  expect(send.mock.calls.map(([alert]) => alert.userId)).toEqual([beto.id]);
});

describe('a visit that stays with the previous agent', () => {
  const visit = async (conversationId: string, buyerJid: string) => {
    const startAt = new Date(Date.now() + 86_400_000);
    const [viewing] = await dbm.db
      .insert(dbm.viewings)
      .values({
        userId: ana.id,
        orgId,
        listingId,
        conversationId,
        buyerJid,
        startAt,
        endAt: new Date(startAt.getTime() + 1_800_000),
        status: 'confirmed',
        source: 'whatsapp_ai',
        buyerToken: randomUUID(),
      })
      .returning();
    return viewing!;
  };
  const decision = (viewing: { id: string; startAt: Date }, conversationId: string, buyerJid: string) =>
    ({
      kind: 'buyer_decision',
      userId: ana.id,
      viewingId: viewing.id,
      buyerJid,
      conversationId,
      listingId,
      decision: 'confirmed',
      startAtIso: viewing.startAt.toISOString(),
      listingLabel: 'San Telmo',
      agentTimezone: 'UTC',
      locale: 'es-AR',
      buyerLocale: 'es',
      deliveryKey: `decision-${viewing.id}`,
    }) as unknown as ViewingNotification;

  it('still reaches the buyer on WhatsApp, once', async () => {
    const met = await meetAna();
    const viewing = await visit(met.threadId, buyer);
    await handOvers.assign(met);
    const sender = senders.createViewingSenders({
      assignedUserId: ana.id,
      sendToJid: async () => null,
      sendBuyerText: async (jid, text, conversationId) =>
        (await routing.forConversation(conversationId, jid))!.sendTextTracked!(jid, text),
    });
    const notice = {
      deliveryKey: `decision-${viewing.id}`,
      viewingId: viewing.id,
      conversationId: met.threadId,
      buyerJid: buyer,
      text: 'Visita confirmada',
      listingId,
    };
    await sender.sendBuyer(notice);
    await sender.sendBuyer(notice);
    expect(sentTo(ana)).toEqual(['Visita confirmada']);
  });

  it('still reaches the buyer in the website chat', async () => {
    const session = `web:${randomUUID()}`;
    const [thread] = await dbm.db
      .insert(dbm.conversations)
      .values({ userId: beto.id, orgId, buyerJid: session, channel: 'web', listingId })
      .returning();
    const viewing = await visit(thread!.id, session);
    const publish = vi.fn(async () => 1);
    await webChat.postViewingNoticeToWebChat(
      decision(viewing, thread!.id, session),
      publish,
    );
    expect(publish).toHaveBeenCalledTimes(1);
  });
});

describe('the thread decides the workspace, not what its people have open', () => {
  const open = (agent: Agent, activeOrgId: string | null) =>
    dbm.db.update(dbm.users).set({ activeOrgId }).where(eq(dbm.users.id, agent.id));
  const everywhere = async () => ({
    threads: await dbm.db
      .select()
      .from(dbm.conversations)
      .where(eq(dbm.conversations.buyerJid, buyer)),
    leads: await dbm.db.select().from(dbm.leads).where(eq(dbm.leads.buyerJid, buyer)),
  });
  const expectOneTeamBuyer = async () => {
    const found = await everywhere();
    expect(found.threads.map((t) => [t.userId, t.orgId])).toEqual([[beto.id, orgId]]);
    expect(found.leads.map((l) => [l.userId, l.orgId])).toEqual([[beto.id, orgId]]);
  };

  it.each([
    ['the holder', () => open(beto, null)],
    ['the agent whose number it is', () => open(ana, null)],
    ['both', () => Promise.all([open(ana, null), open(beto, null)])],
    [
      'an agent who may only look now',
      async () => {
        await open(ana, null);
        await dbm.db
          .update(dbm.orgMembers)
          .set({ role: 'viewer' })
          .where(eq(dbm.orgMembers.userId, ana.id));
      },
    ],
  ])('with Personal open: %s', async (_who, change) => {
    const met = await meetAna();
    await write(ana, 'Hola de nuevo');
    await settle();
    await handOvers.assign(met);
    await dbm.db
      .update(dbm.conversations)
      .set({ mode: 'auto', replyToken: null })
      .where(eq(dbm.conversations.id, met.threadId));
    for (const agent of [ana, beto]) agent.transport.sent.length = 0;
    // A viewer may not own listings either.
    await dbm.db
      .update(dbm.listings)
      .set({ userId: beto.id })
      .where(eq(dbm.listings.id, listingId));
    await change();

    await write(ana, 'Quiero hablar con una persona');
    await settle();
    await expectOneTeamBuyer();
    const [thread] = await threads();
    expect(thread!.mode).toBe('awaiting_agent');
    expect(sentTo(ana)).toHaveLength(1);
    expect(sentTo(beto)).toEqual([]);
    expect(sentTo(beto, beto.personal)).toHaveLength(1);

    await beto.transport.emitIncoming({
      fromJid: beto.personal,
      fromName: 'Beto',
      text: `#${thread!.replyToken} Te llamo hoy`,
      timestamp: new Date(),
      providerMessageId: randomUUID(),
      isGroup: false,
      isBroadcast: false,
      isFromMe: false,
    } as never);
    await settle();
    expect(sentTo(ana).at(-1)).toContain('Te llamo hoy');

    await write(ana, 'STOP');
    await settle();
    await expectOneTeamBuyer();
    expect((await threads())[0]!.mode).toBe('opted_out');
  });

  it('a new buyer still belongs to the workspace that is open', async () => {
    await open(ana, null);
    await write(ana, 'Hola, ¿qué tenés en venta?');
    await settle();
    expect((await everywhere()).threads.map((t) => [t.userId, t.orgId])).toEqual([
      [ana.id, null],
    ]);
  });

  it('a code names the chat when a buyer has a private and a team one', async () => {
    await handOvers.assign(await meetAna());
    await write(ana, 'Quiero hablar con una persona');
    await settle();
    const [team] = await threads();
    const [privately] = await dbm.db
      .insert(dbm.conversations)
      .values({ userId: beto.id, buyerJid: buyer })
      .returning();
    await open(beto, null);
    await beto.transport.emitIncoming({
      fromJid: beto.personal,
      fromName: 'Beto',
      text: `#${team!.replyToken} Te llamo hoy`,
      timestamp: new Date(),
      providerMessageId: randomUUID(),
      isGroup: false,
      isBroadcast: false,
      isFromMe: false,
    } as never);
    await settle();
    const rows = await dbm.db
      .select()
      .from(dbm.messages)
      .where(eq(dbm.messages.direction, 'agent_reply_in'));
    expect(rows.filter((m) => m.conversationId === team!.id)).toHaveLength(1);
    expect(rows.filter((m) => m.conversationId === privately!.id)).toEqual([]);
    expect((await threads())[0]!.mode).toBe('auto');
    await dbm.db
      .delete(dbm.conversations)
      .where(eq(dbm.conversations.id, privately!.id));
  });
});

describe('a command is about the agent’s own thread', () => {
  const command = async (text: string, extra: object = {}) => {
    await beto.transport.emitIncoming({
      fromJid: beto.personal,
      fromName: 'Beto',
      text,
      timestamp: new Date(),
      providerMessageId: randomUUID(),
      isGroup: false,
      isBroadcast: false,
      isFromMe: false,
      ...extra,
    } as never);
    await settle();
  };
  const commands: Record<string, { run: () => Promise<void>; from?: 'taken_over'; mode: string }> = {
    quote: { run: () => command('Te llamo hoy', { quotedMessageId: 'alert-1' }), mode: 'auto' },
    code: { run: () => command('#B7K Te llamo hoy'), mode: 'auto' },
    '/take': { run: () => command('/take'), mode: 'taken_over' },
    '/take with a code': { run: () => command('/take #B7K'), mode: 'taken_over' },
    '/handback': { run: () => command('/handback'), from: 'taken_over', mode: 'auto' },
  };

  it.each(Object.entries(commands))(
    '%s, with the team open where Ana has the same buyer',
    async (_name, { run, from, mode }) => {
      const { threadId } = await meetAna();
      const [privately] = await dbm.db
        .insert(dbm.conversations)
        .values({
          userId: beto.id,
          buyerJid: buyer,
          mode: from ?? 'awaiting_agent',
          replyToken: 'B7K',
          // Older than Ana's, so nothing but whose it is can decide.
          lastMessageAt: new Date(Date.now() - 3_600_000),
        })
        .returning();
      await dbm.db.insert(dbm.messages).values({
        conversationId: privately!.id,
        direction: 'escalation_out',
        bodyText: 'Carla espera',
        aiMeta: { providerMessageId: 'alert-1' },
      });
      const messagesOf = async (id: string) =>
        (await dbm.db.select().from(dbm.messages).where(eq(dbm.messages.conversationId, id))).length;
      const before = await messagesOf(threadId);
      try {
        await run();
        const modeOf = async (id: string) =>
          (await dbm.db.select().from(dbm.conversations).where(eq(dbm.conversations.id, id)))[0]!.mode;
        expect(await modeOf(privately!.id)).toBe(mode);
        expect(await modeOf(threadId)).toBe('auto');
        expect(await messagesOf(threadId)).toBe(before);
        expect(sentTo(ana)).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await dbm.db.delete(dbm.conversations).where(eq(dbm.conversations.id, privately!.id));
      }
    },
  );
});

describe('a visit booked in the chat', () => {
  const states: Record<string, { before: () => Promise<unknown>; channel: 'whatsapp' | 'email' }> = {
    'WhatsApp works': { before: async () => {}, channel: 'whatsapp' },
    'the phone was disconnected': {
      before: () => dbm.markWaDisconnected(ana.id, 'logged_out'),
      channel: 'email',
    },
    'the pairing never finished': {
      before: () =>
        dbm.db
          .update(dbm.whatsappSessions)
          .set({ lastConnectedAt: null })
          .where(eq(dbm.whatsappSessions.userId, ana.id)),
      channel: 'email',
    },
    'there is no number': {
      before: () =>
        dbm.db.delete(dbm.whatsappSessions).where(eq(dbm.whatsappSessions.userId, ana.id)),
      channel: 'email',
    },
  };

  it.each(Object.entries(states))(
    'tells the listing’s agent once: %s',
    async (_name, { before, channel }) => {
      const met = await meetAna();
      await handOvers.assign(met);
      await dbm.db
        .update(dbm.agentProfile)
        .set({ personalWhatsappE164: `+${ana.personal.split('@')[0]}` })
        .where(eq(dbm.agentProfile.userId, ana.id));
      await dbm.db
        .update(dbm.listings)
        .set({ acceptsViewings: true })
        .where(eq(dbm.listings.id, listingId));
      await dbm.db.insert(dbm.availabilityWindows).values(
        [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
          userId: ana.id,
          weekday,
          startMinute: 9 * 60,
          endMinute: 18 * 60,
        })),
      );
      await before();
      await write(beto, 'Quiero visitar el departamento');
      await settle();
      await write(beto, '1');
      await settle();

      const [visit] = await dbm.db
        .select()
        .from(dbm.viewings)
        .where(eq(dbm.viewings.orgId, orgId));
      expect(visit?.userId).toBe(ana.id);
      const [notice] = await dbm.db
        .select()
        .from(dbm.jobOutbox)
        .where(eq(dbm.jobOutbox.dedupeKey, `viewing-request_${visit!.id}`));
      const payload = notice!.payload as {
        notification: { agentPersonalJid: string | null };
        email?: { to: string };
      };
      expect(payload.notification.agentPersonalJid).toBe(
        channel === 'whatsapp' ? ana.personal : null,
      );
      expect(payload.email?.to).toBe(
        channel === 'email' ? `${ana.id}@test.local` : undefined,
      );
      await dbm.db.delete(dbm.jobOutbox).where(eq(dbm.jobOutbox.id, notice!.id));
    },
  );
});

describe('when the engine of the new agent cannot start', () => {
  beforeEach(async () => {
    await handOvers.assign(await meetAna());
    ana.engine = null as never;
    const alone = [ana];
    ana.transport = new FakeTransport({ ownJid: ana.work });
    await ana.transport.connect();
    ana.engine = buildEngine(ana, alone);
    ana.engine.attach();
  });

  it('keeps the message, and tells the agent whose number it is', async () => {
    await write(ana, '¿Tiene balcón?');
    await settle();
    expect((await transcript()).at(-1)!.bodyText).toBe('¿Tiene balcón?');
    expect(sentTo(ana)).toEqual([]);
    expect(sentTo(ana, ana.personal)).toHaveLength(1);
  });

  it('honours a STOP, answered once', async () => {
    await write(ana, 'STOP');
    await settle();
    expect((await threads())[0]).toMatchObject({ mode: 'opted_out', userId: beto.id });
    expect(sentTo(ana)).toHaveLength(1);
  });
});

/**
 * The thread goes to Beto right before the n-th thing Ana's engine asks of
 * anything outside itself, for every n.
 */
describe('a hand-over at any moment of a turn', () => {
  type Opts = Record<string, unknown> & { policy: unknown };
  const optsOf = (agent: Agent) => (agent.engine as unknown as { opts: Opts }).opts;

  function interceptCalls(agent: Agent, before: (name: string) => Promise<void>) {
    const wrap = <T extends object>(target: T, path: string): T =>
      new Proxy(target, {
        get(object, key) {
          const value = Reflect.get(object, key, object) as unknown;
          if (typeof value !== 'function') return value;
          return (...args: unknown[]) => {
            const result = () => value.apply(object, args);
            // Not asynchronous, so nothing can happen in between.
            if (/^(on|once|off|getOwnJid|detect)/.test(String(key))) return result();
            return before(`${path}.${String(key)}`).then(result);
          };
        },
      });
    const opts = optsOf(agent);
    for (const [name, value] of Object.entries(opts)) {
      if (/^(inThreadOf|onSideEffectError|detect|now)/.test(name)) continue;
      if (typeof value === 'function') {
        opts[name] = (...args: unknown[]) =>
          before(name).then(() => (value as (...a: unknown[]) => unknown)(...args));
      } else if (['storage', 'messages', 'policy', 'billing'].includes(name) && value) {
        opts[name] = wrap(value as object, name);
      }
    }
    const engine = agent.engine as unknown as { transport: object };
    engine.transport = wrap(engine.transport, 'transport');
  }

  interface Branch {
    decide: (who: string) => unknown;
    text?: string;
    extra?: object;
    opts?: object;
    /** Bring the thread where the hand-over is to be tried. */
    before?: () => Promise<void>;
    act?: () => Promise<void>;
    check: (at: string) => Promise<void>;
  }
  const state = async () => (await threads())[0]!;
  const alertRows = async () =>
    (await transcript()).filter((m) => m.direction === 'escalation_out');
  const toBuyer = () => [...sentTo(ana), ...sentTo(beto)];
  const waitsForBeto = async (at: string) => {
    expect((await state()).mode, at).toBe('awaiting_agent');
    expect(toBuyer(), at).toHaveLength(1);
    expect(await alertRows(), at).toHaveLength(1);
    expect(sentTo(beto, beto.personal), at).toHaveLength(1);
  };
  const answeredOnce = async (at: string) => {
    expect((await state()).mode, at).toBe('auto');
    expect(toBuyer(), at).toHaveLength(1);
    expect(toBuyer()[0], at).toMatch(/^respuesta/);
    expect(await alertRows(), at).toHaveLength(0);
  };
  const say = (text: string) =>
    ana.transport.emitIncoming({
      fromJid: ana.personal,
      fromName: 'Ana',
      text,
      timestamp: new Date(),
      providerMessageId: randomUUID(),
      isGroup: false,
      isBroadcast: false,
      isFromMe: false,
    } as never);
  const draft = (who: string) => ({ kind: 'draft', text: `respuesta de ${who}` });
  const park = async () => {
    await write(ana, '¿Tiene balcón?');
    await settle();
    expect((await state()).mode).toBe('reply_pending_approval');
  };

  const branches: Record<string, Branch> = {
    answer: {
      decide: (who) => ({ kind: 'answer', text: `respuesta de ${who}` }),
      check: answeredOnce,
    },
    'answer that fails to go out': {
      decide: (who) => ({ kind: 'answer', text: `respuesta de ${who}` }),
      opts: { failFirst: true },
      check: async (at) => {
        // Beto's assistant answers it, or he is asked.
        if ((await state()).mode === 'auto') await answeredOnce(at);
        else await waitsForBeto(at);
      },
    },
    escalate: { decide: () => ({ kind: 'escalate' }), check: waitsForBeto },
    'escalate, held until morning': {
      decide: () => ({
        kind: 'escalate',
        offHoursDeferred: true,
        deferUntil: Date.now() + 3_600_000,
      }),
      opts: { hold: true },
      check: async (at) => {
        expect((await state()).mode, at).toBe('awaiting_agent');
        expect(toBuyer(), at).toHaveLength(1);
        const rows = await alertRows();
        expect(rows, at).toHaveLength(1);
        const open = held.filter((job) => job.alertId === rows[0]!.aiMeta?.alertId);
        expect(open, at).toHaveLength(1);
        const send = vi.fn(async (_alert: { userId: string }) => {});
        for (const job of held) await alerts.deliverIfStillOpen(job, send);
        expect(send.mock.calls.map(([alert]) => alert.userId), at).toEqual([beto.id]);
      },
    },
    draft: {
      decide: draft,
      check: async (at) => {
        const thread = await state();
        expect(thread.mode, at).toBe('reply_pending_approval');
        expect(thread.pendingDraft, at).toContain('respuesta de');
        expect(toBuyer(), at).toEqual([]);
        expect(await alertRows(), at).toHaveLength(1);
        expect(sentTo(beto, beto.personal), at).toHaveLength(1);
      },
    },
    'a booked visit': {
      decide: (who) =>
        who === 'Ana'
          ? { kind: 'answer', text: 'respuesta: visita reservada', settled: true }
          : { kind: 'answer', text: 'respuesta de Beto' },
      check: async (at) => {
        await answeredOnce(at);
        // Whoever booked it, the buyer hears about it.
        if (decidedBy.includes('Ana')) expect(toBuyer(), at).toEqual(['respuesta: visita reservada']);
      },
    },
    media: {
      decide: () => ({ kind: 'escalate' }),
      text: '[image]',
      extra: {
        nonTextKind: 'image',
        media: { kind: 'image', url: null, mimeType: 'image/png', sizeBytes: 10, mediaId: 'f' },
      },
      check: waitsForBeto,
    },
    STOP: {
      decide: () => ({ kind: 'escalate' }),
      text: 'STOP',
      check: async (at) => {
        expect((await state()).mode, at).toBe('opted_out');
        expect(toBuyer(), at).toHaveLength(1);
        expect(sentTo(beto, beto.personal), at).toEqual([]);
      },
    },
    'the agent approves': {
      decide: draft,
      before: park,
      act: () => say('ok'),
      check: async (at) => {
        const thread = await state();
        // Sent, or Beto is asked about the same question.
        if (toBuyer().length === 1) expect(thread.mode, at).toBe('auto');
        else {
          expect(toBuyer(), at).toEqual([]);
          expect(thread.mode, at).toBe('reply_pending_approval');
          expect(thread.pendingDraft, at).toContain('respuesta de');
        }
      },
    },
    'the agent answers': {
      decide: draft,
      before: park,
      act: () => say('respuesta propia'),
      check: async (at) => {
        const thread = await state();
        if (toBuyer().length === 1) {
          expect(toBuyer()[0], at).toContain('respuesta propia');
          expect(thread.mode, at).toBe('auto');
        } else {
          expect(toBuyer(), at).toEqual([]);
          expect(thread.mode, at).toBe('reply_pending_approval');
          expect(thread.pendingDraft, at).toContain('respuesta de');
        }
      },
    },
  };
  let held: import('../src/messaging/agent-alerts').AgentAlert[] = [];
  let decidedBy: string[] = [];

  /** One run; returns the calls it made, in order. */
  async function run(branch: Branch, moveAt: number): Promise<string[]> {
    await dbm.db.delete(dbm.leads).where(eq(dbm.leads.orgId, orgId));
    await dbm.db.delete(dbm.conversations).where(eq(dbm.conversations.orgId, orgId));
    held = [];
    decidedBy = [];
    buyer = phone();
    const agents = [ana, beto];
    for (const agent of agents) {
      agent.transport = new FakeTransport({ ownJid: agent.work });
      await agent.transport.connect();
      agent.engine = buildEngine(agent, agents);
      const name = agent === ana ? 'Ana' : 'Beto';
      const opts = optsOf(agent);
      opts.policy = {
        decide: async () => {
          decidedBy.push(name);
          return branch.decide(name);
        },
      };
      opts.enqueueDeferredEscalation = async (job: (typeof held)[number]) => {
        held.push(job);
      };
      (agent.engine as unknown as { debouncer: unknown }).debouncer = null;
      agent.engine.attach();
    }
    const met = await meetAna();
    await dbm.db
      .delete(dbm.messages)
      .where(eq(dbm.messages.conversationId, met.threadId));
    await branch.before?.();
    for (const agent of agents) agent.transport.sent.length = 0;
    decidedBy = [];
    held = [];
    errors.length = 0;
    const failing = vi.spyOn(ana.transport, 'sendTextTracked');
    if (branch.opts && 'failFirst' in branch.opts) {
      const real = FakeTransport.prototype.sendTextTracked.bind(ana.transport);
      let failed = false;
      failing.mockImplementation(async (jid, text) => {
        if (jid === buyer && !failed) {
          failed = true;
          throw new Error('provider down');
        }
        return real(jid, text);
      });
    }

    const calls: string[] = [];
    let moved: Promise<unknown> | null = null;
    interceptCalls(ana, async (name) => {
      calls.push(name);
      if (calls.length === moveAt) moved = handOvers.assign(met);
      if (calls.length === moveAt) await moved;
    });
    if (branch.act) await branch.act();
    else await write(ana, branch.text ?? '¿Tiene balcón?', branch.extra);
    await settle();
    failing.mockRestore();
    if (moveAt === 0) return calls;
    const at = `before call ${moveAt} (${calls[moveAt - 1]}), after ${calls[moveAt - 2]}`;
    expect(moved, at).not.toBeNull();
    expect((await threads()).map((t) => t.userId), at).toEqual([beto.id]);
    const inbound = (await transcript()).filter((m) => m.direction === 'in');
    expect(inbound, at).toHaveLength(1);
    await branch.check(at);
    return calls;
  }

  it.each(Object.entries(branches))('%s', async (name, branch) => {
    const calls = await run(branch, 0);
    const wrong: string[] = [];
    // A hand-over changes what is called next, but not what came before it.
    for (let n = 1; n <= calls.length; n++) {
      try {
        await run(branch, n);
      } catch (err) {
        wrong.push(`${(err as Error).message.slice(0, 400)}`);
      }
    }
    expect(wrong, `${name}: ${wrong.length} of ${calls.length}`).toEqual([]);
    expect(calls.length).toBeGreaterThan(5);
  }, 120_000);
});

it('messages, modes, hand-overs and merges of the same buyers never deadlock', async () => {
  const { DrizzleConversationStorage } = await import('../src/messaging/storage-drizzle');
  const deadlocks: string[] = [];
  for (let round = 0; round < 50; round++) {
    const people = await Promise.all(
      [ana, beto].map(async (agent) => {
        const jid = phone();
        const bsuid = randomUUID();
        const recorder = new recorderModule.DrizzleMessageRecorder(agent.id);
        await recorder.recordInbound(`${bsuid}@bsuid.kapso`, 'Hi', randomUUID(), {
          businessScopedUserId: bsuid,
        });
        await recorder.recordInbound(jid, 'Hi', randomUUID());
        const threads = await dbm.db
          .select()
          .from(dbm.conversations)
          .where(inArray(dbm.conversations.buyerJid, [jid, `${bsuid}@bsuid.kapso`]));
        const people = await dbm.db
          .insert(dbm.leads)
          .values(
            threads.map((t) => ({
              userId: agent.id,
              orgId,
              conversationId: t.id,
              buyerJid: t.buyerJid,
            })),
          )
          .returning();
        return { agent, jid, bsuid, recorder, leads: people };
      }),
    );
    const work = people.flatMap((p, n) => {
      const other = people[1 - n]!;
      return [
        // The phone turns up for a buyer known by id only: both threads merge.
        ['message', () =>
          p.recorder.recordInbound(p.jid, 'Again', randomUUID(), { businessScopedUserId: p.bsuid })],
        ['other number', () => other.recorder.recordInbound(p.jid, 'Hello?', randomUUID())],
        ['mode', () => new DrizzleConversationStorage(p.agent.id).setMode(p.jid, 'escalated')],
        ['stop', () => new DrizzleConversationStorage(other.agent.id).setMode(p.jid, 'opted_out')],
        ['assign', () =>
          dbm.reassignLead({ orgId, leadId: p.leads[0]!.id, toUserId: other.agent.id })],
        ['merge', () =>
          dbm.mergeLeads({
            survivorId: p.leads[1]!.id,
            mergedId: p.leads[0]!.id,
            actorUserId: p.agent.id,
          })],
      ] as [string, () => Promise<unknown>][];
    });
    await Promise.all(
      work.map(async ([name, run], i) => {
        // Staggered differently each round.
        await new Promise((r) => setTimeout(r, (i * 7 + round * 5) % 12));
        await run().catch((err: Error & { cause?: { code?: string }; code?: string }) => {
          if ((err.cause?.code ?? err.code) === '40P01') deadlocks.push(`${round}: ${name}`);
        });
      }),
    );
  }
  expect(deadlocks).toEqual([]);
}, 120_000);

it("logs a team visit's outcome from the phone with Personal open", async () => {
  const startAt = new Date(Date.now() - 3_600_000);
  const [visit] = await dbm.db
    .insert(dbm.viewings)
    .values({
      userId: ana.id,
      orgId,
      listingId,
      startAt,
      endAt: new Date(startAt.getTime() + 1_800_000),
      status: 'confirmed',
      source: 'public_page',
      outcomePromptedAt: new Date(),
    })
    .returning();
  await dbm.db.update(dbm.users).set({ activeOrgId: null }).where(eq(dbm.users.id, ana.id));
  await write(ana, '1', { fromJid: ana.personal });
  await settle();
  const [after] = await dbm.db
    .select()
    .from(dbm.viewings)
    .where(eq(dbm.viewings.id, visit!.id));
  expect(after!.outcome).toBe('attended');
});

it('keeps the imported name of a contact, and takes that of the profile without one', async () => {
  const known = phone();
  await dbm.db.insert(dbm.leads).values({
    userId: ana.id, orgId, buyerJid: known, state: 'soft', preferences: { name: 'María López' },
  });
  const recorder = new recorderModule.DrizzleMessageRecorder(ana.id);
  const other = phone();
  for (const jid of [known, other]) {
    await recorder.recordInbound(jid, 'Hola', randomUUID(), { buyerName: 'Mari' });
  }
  const rows = await dbm.db
    .select()
    .from(dbm.conversations)
    .where(inArray(dbm.conversations.buyerJid, [known, other]));
  expect(new Map(rows.map((r) => [r.buyerJid, r.buyerName]))).toEqual(
    new Map([[known, 'María López'], [other, 'Mari']]),
  );
});

it('counts a message for the number that got it, whoever holds the thread', async () => {
  const { listSessions } = await import('../src/wa-health-alarm');
  const at = new Date(Date.now() - 60_000);
  const [thread] = await dbm.db
    .insert(dbm.conversations)
    .values({ userId: beto.id, orgId, buyerJid: phone(), mode: 'auto', channel: 'whatsapp' })
    .returning();
  await dbm.db.insert(dbm.messages).values({
    conversationId: thread!.id, direction: 'in', senderJid: thread!.buyerJid,
    bodyText: 'Hola', createdAt: at, aiMeta: { receivedBy: ana.id },
  });
  const last = new Map((await listSessions()).map((r) => [r.userId, r.lastInboundAt]));
  expect(new Date(last.get(ana.id)!).getTime()).toBe(at.getTime());
  expect(last.get(beto.id)).toBeNull();
});

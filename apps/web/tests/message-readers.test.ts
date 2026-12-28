import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { asc, eq } from 'drizzle-orm';
import {
  agentProfile,
  conversations,
  createOrganization,
  db,
  leads,
  listings,
  loadFirstResponseSamples,
  messageDelivered,
  messageKind,
  messages,
  organizations,
  orgMembers,
  users,
  viewings,
  type MessageKind,
} from '@reeltor/db';
import { FakeLlmClient } from '@reeltor/conversation';
import { createContactConversation, promoteWebChatConversation } from '@reeltor/listings';
import type { NextRequest } from 'next/server';

/**
 * Writers and readers of `messages` have to agree on what a row means. Each
 * writer runs for real against a thread with an open question, as do the rows
 * v1.4.0 left behind; then every reader says what it makes of the result.
 */

const session = vi.hoisted(() => ({ id: '' }));
vi.mock('@/lib/ensure-user', () => ({
  UnauthenticatedError: class extends Error {},
  ensureUser: async () => ({ id: session.id, locale: 'en' }),
}));
vi.mock('@/lib/org-context', () => ({
  ViewerReadOnlyError: class extends Error {},
  assertNotViewer: async () => {},
}));
vi.mock('@/lib/rate-limit', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/rate-limit')>()),
  checkRateLimit: async () => ({ allowed: true, count: 1, retryAfter: 0 }),
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }));
vi.mock('@reeltor/storage-notify/notify', async (importActual) => ({
  ...(await importActual<typeof import('@reeltor/storage-notify/notify')>()),
  notifyLeadArrived: vi.fn(),
  notifyFirstLead: vi.fn(),
  notifyEscalation: vi.fn(),
}));

import { POST as listingChat, __setLlmFactoryForTests } from '@/app/api/listing-chat/route';
import { GET as publicHistory } from '@/app/api/listing-chat/[sessionId]/route';
import { POST as replyFromInbox } from '@/app/api/inbox/reply/route';
import { GET as conversationsCsv } from '@/app/api/me/export/conversations.csv/route';
import { getDashboardData } from '@/lib/dashboard';
import { getLeadEnrichments, getLeadMessageCount } from '@/lib/leads';
import { messageAuthor } from '@/lib/message-author';
import { getConversationWithMessages, listConversationsForAgent } from '@/lib/threads';
import { ANA, AGENT, setup } from '../../worker/tests/helpers/engine-harness';
import { recordAlertDelivered } from '../../worker/src/messaging/agent-alerts';
import { createDrizzleConversationLookup } from '../../worker/src/messaging/conversation-lookup-drizzle';
import {
  beginFirstTouchDelivery,
  reserveFirstTouchCredit,
  succeedFirstTouchCredit,
} from '../../worker/src/messaging/first-touch-billing';
import { recordHandoffGivenUp } from '../../worker/src/messaging/handoff-failure';
import { DrizzleMessageRecorder } from '../../worker/src/messaging/message-recorder';
import { DrizzleConversationStorage } from '../../worker/src/messaging/storage-drizzle';
import { createViewingSenders } from '../../worker/src/messaging/viewing-buyer-sender';
import { postViewingNoticeToWebChat } from '../../worker/src/messaging/viewing-web-chat';
import { createDurableWaOutboundHandler } from '../../worker/src/messaging/wa-outbound-bridge';
import { makeDefaultOwnerReportDeps } from '../../worker/src/owner-report-sweep';

const QUESTION = '¿Aceptan mascotas?';
type Meta = Record<string, unknown> | null;
type Written = typeof messages.$inferSelect;

interface Thread {
  userId: string;
  listingId: string;
  slug: string;
  conversationId: string;
  buyerJid: string;
  recorder: DrizzleMessageRecorder;
}

const seeded: string[] = [];
let n = 0;

/** A thread whose only message is the buyer's question. */
async function thread(
  channel: 'whatsapp' | 'web' = 'whatsapp',
  orgId: string | null = null,
): Promise<Thread> {
  const userId = crypto.randomUUID();
  seeded.push(userId);
  session.id = userId;
  const slug = `arce-${++n}`;
  const buyerJid = channel === 'web' ? `web:${crypto.randomUUID()}` : ANA;
  await db.insert(users).values({ id: userId, email: `${userId}@test.local` });
  await db
    .insert(agentProfile)
    .values({ userId, slug: `carla-${userId}`, displayName: 'Carla' });
  if (orgId) {
    await db.insert(orgMembers).values({ orgId, userId, role: 'agent' });
    await db.update(users).set({ activeOrgId: orgId }).where(eq(users.id, userId));
  }
  const [listing] = await db
    .insert(listings)
    .values({
      userId,
      orgId,
      slug,
      status: 'active',
      isPublished: true,
      acceptsViewings: true,
      addressFull: 'Arce 950',
    })
    .returning();
  const [conversation] = await db
    .insert(conversations)
    .values({
      userId,
      orgId,
      buyerJid,
      channel,
      listingId: listing!.id,
      lastMessageAt: new Date(),
    })
    .returning();
  await db.insert(leads).values({
    userId,
    orgId,
    conversationId: conversation!.id,
    buyerJid,
    preferences: {},
    state: 'soft',
  });
  const recorder = new DrizzleMessageRecorder(userId);
  await db.insert(messages).values({
    conversationId: conversation!.id,
    direction: 'in',
    bodyText: QUESTION,
    waMessageId: `q-${userId}`,
    createdAt: new Date(Date.now() - 60_000),
  });
  return {
    userId,
    listingId: listing!.id,
    slug,
    conversationId: conversation!.id,
    buyerJid,
    recorder,
  };
}

const engineOn = (t: Thread, decide: Parameters<typeof setup>[0]) =>
  setup({
    storage: new DrizzleConversationStorage(t.userId),
    messages: t.recorder,
    ...decide,
  });

function firstTouch(t: Thread, send: () => Promise<{ providerMessageId: string }>) {
  const handle = createDurableWaOutboundHandler({
    userId: t.userId,
    messages: t.recorder,
    getTransport: () =>
      ({ getOwnJid: () => AGENT, sendText: send, sendTextTracked: send }) as never,
    markFailed: (id, code) => t.recorder.markOutboundFailed(id, code),
    jitter: { minMs: 0, maxMs: 0, sleep: async () => {} },
  });
  return handle({
    kind: 'first_touch',
    buyerJid: t.buyerJid,
    text: 'Hola Ana, entró un depto para vos',
    conversationId: t.conversationId,
    listingId: t.listingId,
  });
}

const neverLeft = (t: Thread) =>
  recordHandoffGivenUp({
    userId: t.userId,
    orgId: null,
    command: {
      kind: 'first_touch',
      buyerJid: t.buyerJid,
      text: 'Hola Ana',
      conversationId: t.conversationId,
      listingId: t.listingId,
    },
  } as never);

const AI_ANSWER =
  '{"answer":"Sí","confidence":0.95,"mustEscalate":false,"escalationReason":null}';

const notice = (t: Thread) =>
  ({
    kind: 'buyer_decision',
    decision: 'confirmed',
    userId: t.userId,
    viewingId: crypto.randomUUID(),
    buyerJid: t.buyerJid,
    conversationId: t.conversationId,
    listingId: t.listingId,
    startAtIso: '2027-06-08T17:00:00Z',
    listingLabel: 'Arce 950',
    agentTimezone: 'UTC',
    locale: 'es-AR',
    buyerLocale: 'es',
    manageUrl: 'https://app.test/vi/abc',
  }) as const;

function viewingToWhatsapp(t: Thread, send: () => Promise<{ providerMessageId: string }>) {
  const { viewingId } = notice(t);
  return createViewingSenders({
    assignedUserId: t.userId,
    sendToJid: async () => {},
    sendBuyerText: send,
  }).sendBuyer({
    deliveryKey: `viewing-decision_${viewingId}`,
    viewingId,
    conversationId: t.conversationId,
    buyerJid: t.buyerJid,
    text: 'Tu visita está confirmada',
    listingId: t.listingId,
  });
}

const accepted = async () => ({ providerMessageId: `wamid.${crypto.randomUUID()}` });
const refused = async () => {
  throw new Error('refused');
};

function chat(t: Thread, message: string) {
  return listingChat(
    new Request('http://localhost/api/listing-chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' },
      body: JSON.stringify({
        sessionId: t.buyerJid.slice('web:'.length),
        listingId: t.listingId,
        listingSlug: t.slug,
        message,
      }),
    }) as unknown as NextRequest,
  );
}

const inboxReply = (t: Thread) =>
  replyFromInbox(
    new Request('http://localhost/api/inbox/reply', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ conversationId: t.conversationId, text: 'Sí, aceptan' }),
    }),
  );

/** `closes`: the question needs no further answer. */
interface Case {
  name: string;
  channel?: 'web';
  write: (t: Thread) => Promise<unknown>;
  rows: Array<[MessageKind, 'failed'?]>;
  closes: boolean;
}

const V14 = (
  name: string,
  direction: Written['direction'],
  aiMeta: Meta,
  kind: Case['rows'][number],
  closes: boolean,
  key: (t: Thread) => string | null = () => null,
  bodyText: string | null = 'texto',
): Case => ({
  name: `v1.4: ${name}`,
  write: (t) =>
    db.insert(messages).values({
      conversationId: t.conversationId,
      direction,
      bodyText,
      aiMeta,
      waMessageId: key(t),
    }),
  rows: [kind],
  closes,
});

const CASES: Case[] = [
  {
    name: 'an AI answer',
    write: async (t) => {
      const e = await engineOn(t, { decide: () => ({ kind: 'answer', text: 'Sí' }) });
      await e.say(ANA, '¿Y cochera?', { providerMessageId: `w-${t.userId}` });
      await e.engine.drain();
    },
    rows: [['buyer'], ['ai']],
    closes: true,
  },
  {
    name: 'an alert with its holding message, then the answer from the phone',
    write: async (t) => {
      const e = await engineOn(t, { decide: () => ({ kind: 'escalate' }) });
      await e.say(ANA, '¿Y cochera?', { providerMessageId: `w-${t.userId}` });
      await e.engine.drain();
      await e.say(AGENT, 'Sí, sin problema');
      await e.engine.drain();
    },
    rows: [['buyer'], ['agent_alert'], ['holding'], ['agent_phone']],
    closes: true,
  },
  {
    name: 'a draft and its approval',
    write: async (t) => {
      const e = await engineOn(t, { decide: () => ({ kind: 'draft', text: 'Sí' }) });
      await e.say(ANA, '¿Y cochera?', { providerMessageId: `w-${t.userId}` });
      await e.engine.drain();
      await e.say(AGENT, 'OK');
      await e.engine.drain();
    },
    rows: [['buyer'], ['agent_alert'], ['ai']],
    closes: true,
  },
  {
    name: 'an opt-out',
    write: async (t) => {
      const e = await engineOn(t, {});
      await e.say(ANA, 'BAJA', { providerMessageId: `w-${t.userId}` });
      await e.engine.drain();
    },
    rows: [['buyer'], ['ai']],
    closes: true,
  },
  {
    name: 'the contact form',
    write: (t) =>
      createContactConversation({
        agentSlug: `carla-${t.userId}`,
        listingId: t.listingId,
        buyerName: 'Ana',
        buyerPhoneE164: '+5491122223333',
        bodyText: '¿Y cochera?',
      }),
    rows: [['buyer']],
    closes: false,
  },
  {
    name: 'a repeated alert that reached the agent',
    write: (t) =>
      recordAlertDelivered(
        { userId: t.userId, summary: 'Ana espera', conversationId: t.conversationId },
        'wamid.alert',
      ),
    rows: [['agent_alert']],
    closes: false,
  },
  {
    name: 'a first touch',
    write: (t) => firstTouch(t, accepted),
    rows: [['first_touch']],
    closes: false,
  },
  {
    name: 'a first touch WhatsApp refused',
    write: (t) => firstTouch(t, refused).catch(() => {}),
    rows: [['first_touch', 'failed']],
    closes: false,
  },
  {
    name: 'a first touch settled later',
    write: async (t) => {
      const reservation = await reserveFirstTouchCredit({
        operationKey: `wa-first-touch:${t.conversationId}:${t.listingId}`,
        runnerUserId: t.userId,
        conversationId: t.conversationId,
        buyerJid: t.buyerJid,
      });
      await beginFirstTouchDelivery(reservation!, {
        conversationId: t.conversationId,
        buyerJid: t.buyerJid,
        bodyText: 'Hola Ana',
      });
      await succeedFirstTouchCredit(reservation!, { providerMessageId: 'wamid.x' });
    },
    rows: [['first_touch']],
    closes: false,
  },
  {
    name: 'a first touch that never left',
    write: neverLeft,
    rows: [['first_touch', 'failed']],
    closes: false,
  },
  {
    name: 'a viewing notice on WhatsApp',
    write: (t) => viewingToWhatsapp(t, accepted),
    rows: [['viewing_notice']],
    closes: false,
  },
  {
    name: 'a viewing notice WhatsApp refused',
    write: (t) => viewingToWhatsapp(t, refused).catch(() => {}),
    rows: [['hidden', 'failed']],
    closes: false,
  },
  {
    name: 'a viewing notice in the website chat, with its WhatsApp copy',
    channel: 'web',
    write: async (t) => {
      await postViewingNoticeToWebChat(notice(t), async () => 1);
      await db
        .update(leads)
        .set({ buyerJid: ANA })
        .where(eq(leads.conversationId, t.conversationId));
      await viewingToWhatsapp(t, accepted);
    },
    rows: [['viewing_notice'], ['hidden']],
    closes: false,
  },
  {
    name: 'an inbox reply',
    channel: 'web',
    write: inboxReply,
    rows: [['agent_inbox']],
    closes: true,
  },
  {
    name: 'an inbox reply that failed',
    channel: 'web',
    write: async (t) => {
      await inboxReply(t);
      const [row] = await db
        .select()
        .from(messages)
        .where(eq(messages.conversationId, t.conversationId))
        .orderBy(asc(messages.direction))
        .then((all) => all.filter((m) => m.direction === 'out'));
      await t.recorder.markOutboundFailed(row!.id, 'send_failed');
    },
    rows: [['agent_inbox', 'failed']],
    closes: false,
  },
  {
    name: 'an AI answer in the website chat',
    channel: 'web',
    write: async (t) => {
      __setLlmFactoryForTests(
        () => new FakeLlmClient(AI_ANSWER),
      );
      expect((await chat(t, '¿Y cochera?')).status).toBe(200);
    },
    rows: [['buyer'], ['ai']],
    closes: true,
  },
  {
    name: 'a first touch that never left, after an AI answer in the website chat',
    channel: 'web',
    write: async (t) => {
      __setLlmFactoryForTests(() => new FakeLlmClient(AI_ANSWER));
      await chat(t, '¿Y cochera?');
      await neverLeft(t);
    },
    rows: [['buyer'], ['ai'], ['first_touch', 'failed']],
    closes: true,
  },
  {
    name: 'an opt-out in the website chat',
    channel: 'web',
    write: (t) => chat(t, 'BAJA'),
    rows: [['buyer'], ['ai']],
    closes: true,
  },
  V14('an alert or a draft', 'escalation_out', null, ['agent_alert'], true),
  V14('an answer from the phone', 'agent_reply_in', null, ['agent_phone'], true),
  V14(
    'an answer from the phone, not translated',
    'agent_reply_in',
    { translationFailed: true },
    ['agent_phone'],
    true,
  ),
  V14('an AI answer', 'out', { source: 'ai_assist' }, ['ai'], true),
  V14('an old inbox reply', 'out', null, ['agent_inbox'], true),
  V14(
    'a first touch',
    'out',
    { source: 'ai_assist', deliveryState: 'accepted', providerMessageId: null },
    ['first_touch'],
    false,
    (t) => `wa-first-touch:${t.conversationId}`,
  ),
  V14(
    'a failed first touch',
    'out',
    { source: 'ai_assist', delivery: 'failed', deliveryState: 'failed' },
    ['first_touch', 'failed'],
    false,
    (t) => `wa-first-touch:${t.conversationId}`,
  ),
  V14(
    'a viewing notice',
    'out',
    { source: 'viewing_notification', deliveryState: 'accepted' },
    ['viewing_notice'],
    false,
  ),
  V14(
    'the WhatsApp copy of a viewing notice',
    'system',
    { source: 'viewing_notification', deliveryState: 'accepted' },
    ['hidden'],
    false,
    () => null,
    null,
  ),
];

/** What each reader makes of a row, by kind. */
const READ: Record<
  MessageKind,
  { author: string; speaker: 'buyer' | 'ai' | 'agent' | null; firstReply: 'ai' | 'human' | null }
> = {
  buyer: { author: 'buyer', speaker: 'buyer', firstReply: null },
  ai: { author: 'ai', speaker: 'ai', firstReply: 'ai' },
  holding: { author: 'ai', speaker: 'ai', firstReply: 'ai' },
  agent_inbox: { author: 'agent', speaker: 'agent', firstReply: 'human' },
  agent_phone: { author: 'agent_reply', speaker: 'agent', firstReply: 'human' },
  first_touch: { author: 'agent', speaker: 'agent', firstReply: null },
  viewing_notice: { author: 'ai', speaker: 'agent', firstReply: null },
  agent_alert: { author: 'escalation', speaker: null, firstReply: null },
  note: { author: 'system', speaker: null, firstReply: null },
  hidden: { author: 'system', speaker: null, firstReply: null },
};

beforeAll(() => {
  process.env.LLM_API_KEY = '';
});
beforeEach(() => __setLlmFactoryForTests(() => null));
afterAll(async () => {
  for (const id of seeded) await db.delete(users).where(eq(users.id, id));
});

describe('every reader agrees with every writer', () => {
  it.each(CASES)('$name', async ({ channel, write, rows: expected, closes }) => {
    const t = await thread(channel);
    await write(t);
    const all = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, t.conversationId))
      .orderBy(asc(messages.createdAt));
    const written = all.slice(1);

    expect(written.map((m) => [messageKind(m), messageDelivered(m)])).toEqual(
      expected.map(([kind, failed]) => [kind, !failed]),
    );

    // The worker: what still waits, and what the model is told.
    const { open } = await t.recorder.openThread(t.buyerJid);
    expect(open.length === 0).toBe(closes);
    const spoken = all.filter(
      (m) => READ[messageKind(m)].speaker && messageDelivered(m),
    );
    const { history, redisclose } = (await createDrizzleConversationLookup(t.userId)(
      t.buyerJid,
    ))!;
    expect(history).toEqual(
      spoken.map((m) => ({ who: READ[messageKind(m)].speaker, text: m.bodyText })),
    );
    const introduced = spoken.some((m) => READ[messageKind(m)].speaker === 'ai');
    expect(await t.recorder.hasPriorAiOutbound(t.buyerJid)).toBe(
      introduced && !channel,
    );
    expect(redisclose).toBe(introduced && channel === 'web');

    // The inbox, the leads list and the dashboard.
    const shown = all.filter((m) => messageKind(m) !== 'hidden');
    const last = shown.at(-1)!;
    const [item] = await listConversationsForAgent(t.userId);
    expect(item!.lastMessagePreview).toBe(last.bodyText);
    expect(item!.aiCreditCount).toBe(
      spoken.filter((m) => READ[messageKind(m)].speaker === 'ai').length,
    );
    expect(
      messageAuthor({
        direction: item!.lastMessageDirection!,
        waMessageId: item!.lastMessageWaId,
        bodyText: item!.lastMessagePreview,
        aiMeta: item!.lastMessageAiMeta,
      }),
    ).toBe(READ[messageKind(last)].author);
    const transcript = await getConversationWithMessages(t.userId, t.conversationId);
    expect(transcript!.messages.map((m) => m.id).sort()).toEqual(
      shown.map((m) => m.id).sort(),
    );
    const leadRows = await db.select().from(leads).where(eq(leads.userId, t.userId));
    const enriched = await getLeadEnrichments(t.userId, leadRows);
    expect(enriched.get(leadRows[0]!.id)!.lastMessagePreview).toBe(last.bodyText);
    expect(await getLeadMessageCount(t.conversationId)).toBe(shown.length);
    const dashboard = await getDashboardData(t.userId);
    expect(dashboard.recent.conversations[0]!.lastMessagePreview).toBeTruthy();
    expect((await (await conversationsCsv()).text()).trim().split('\n').length - 1).toBe(
      shown.reduce((lines, m) => lines + m.bodyText!.split('\n').length, 0),
    );

    // The figures.
    const reply = all.find((m) => {
      const { firstReply } = READ[messageKind(m)];
      return messageDelivered(m) && (firstReply || messageKind(m) === 'first_touch');
    });
    const samples = await loadFirstResponseSamples(t.userId, { since: new Date(0) });
    const by = reply && READ[messageKind(reply)].firstReply;
    expect(samples.map((s) => s.by)).toEqual(by ? [by] : []);
    const report = await makeDefaultOwnerReportDeps().loadStats(
      t.userId,
      { listingId: t.listingId, label: 'Arce 950' },
      { since: new Date(0), until: new Date(Date.now() + 60_000), locale: 'es-AR' } as never,
    );
    expect(report!.answeredByAssistant).toBe(
      all.some((m) => messageKind(m) === 'ai' && messageDelivered(m)) ? 1 : 0,
    );

    // What the buyer can read back on the website.
    if (channel === 'web') {
      const id = t.buyerJid.slice('web:'.length);
      const res = await publicHistory(
        new Request(`http://localhost/api/listing-chat/${id}`) as never,
        { params: Promise.resolve({ sessionId: id }) } as never,
      );
      const { messages: read } = (await res.json()) as { messages: { id: string }[] };
      expect(read.map((m) => m.id)).toEqual(spoken.map((m) => m.id));
    }
  });

  it('shows the buyer nothing of what was sent to the agent', async () => {
    const t = await thread('web');
    await recordAlertDelivered(
      { userId: t.userId, summary: 'Ana espera', conversationId: t.conversationId },
      'wamid.alert',
    );
    const id = t.buyerJid.slice('web:'.length);
    const res = await publicHistory(
      new Request(`http://localhost/api/listing-chat/${id}`) as never,
      { params: Promise.resolve({ sessionId: id }) } as never,
    );
    expect(JSON.stringify(await res.json())).not.toContain('Ana espera');
  });
});

describe('where a website buyer gets news of their viewing', () => {
  const PHONE = '+5491122223333';

  async function booked(phone: string | null, orgId: string | null = null) {
    const t = await thread('web', orgId);
    // Only the chat: a lead is what promotion decides on.
    await db.delete(leads).where(eq(leads.userId, t.userId));
    await db
      .update(conversations)
      .set({ pendingContact: true })
      .where(eq(conversations.id, t.conversationId));
    const [viewing] = await db
      .insert(viewings)
      .values({
        userId: t.userId,
        orgId,
        listingId: t.listingId,
        conversationId: t.conversationId,
        buyerJid: t.buyerJid,
        startAt: new Date('2027-06-08T17:00:00Z'),
        endAt: new Date('2027-06-08T17:30:00Z'),
        status: 'pending',
        source: 'whatsapp_ai',
      })
      .returning();
    const sent: string[] = [];
    const notify = () =>
      createViewingSenders({
        assignedUserId: t.userId,
        sendToJid: async () => {},
        sendBuyerText: async (jid) => {
          sent.push(jid);
          return accepted();
        },
      }).sendBuyer({
        deliveryKey: `viewing-decision_${viewing!.id}`,
        viewingId: viewing!.id,
        conversationId: t.conversationId,
        buyerJid: t.buyerJid,
        text: 'Tu visita está confirmada',
        listingId: t.listingId,
      });
    const promote = () =>
      phone
        ? promoteWebChatConversation({
            conversationId: t.conversationId,
            name: 'Ana',
            phoneE164: phone,
          })
        : Promise.resolve();
    return { t, sent, notify, promote };
  }

  /** The WhatsApp thread the agent already had with this number. */
  async function known(t: Thread, mode: 'auto' | 'opted_out' = 'auto') {
    const [conversation] = await db
      .insert(conversations)
      .values({ userId: t.userId, buyerJid: ANA, mode, lastMessageAt: new Date() })
      .returning();
    await db.insert(leads).values({
      userId: t.userId,
      buyerJid: ANA,
      conversationId: conversation!.id,
      preferences: {},
      state: 'soft',
    });
  }

  it('on the number of a new lead', async () => {
    const { sent, notify, promote } = await booked(PHONE);
    await promote();
    await notify();
    expect(sent).toEqual([ANA]);
  });

  it('on the number of a lead the agent already knew', async () => {
    const { t, sent, notify, promote } = await booked(PHONE);
    await known(t);
    await promote();
    await notify();
    expect(sent).toEqual([ANA]);
  });

  it("on that number too when the lead is a teammate's", async () => {
    const mate = crypto.randomUUID();
    seeded.push(mate);
    await db.insert(users).values({ id: mate, email: `${mate}@test.local` });
    const { org } = await createOrganization({ ownerUserId: mate, name: 'Equipo' });
    const orgId = org.id;
    await db
      .insert(leads)
      .values({ userId: mate, orgId, buyerJid: ANA, preferences: {}, state: 'soft' });
    const { sent, notify, promote } = await booked(PHONE, orgId);
    await promote();
    await notify();
    expect(sent).toEqual([ANA]);
    // Assigned work keeps members in place, so take it down in order.
    for (const table of [viewings, leads, conversations, listings]) {
      await db.delete(table).where(eq(table.orgId, orgId));
    }
    await db.update(users).set({ activeOrgId: null }).where(eq(users.activeOrgId, orgId));
    await db.delete(orgMembers).where(eq(orgMembers.orgId, orgId));
    await db.delete(organizations).where(eq(organizations.id, orgId));
  });

  it('nowhere once that number said STOP in its own thread', async () => {
    const { t, sent, notify, promote } = await booked(PHONE);
    await known(t, 'opted_out');
    await promote();
    await notify();
    expect(sent).toEqual([]);
  });

  it('nowhere else without a number', async () => {
    const { t, sent, notify, promote } = await booked(null);
    await known(t);
    await promote();
    await notify();
    expect(sent).toEqual([]);
  });
});

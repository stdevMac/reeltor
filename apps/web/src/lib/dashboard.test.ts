import { beforeEach, describe, expect, it } from 'vitest';
import { conversations, db, leads, listings, messages, users, viewings } from '@reeltor/db';
import { getDashboardData } from './dashboard';
import { localDayRange } from './day-range';
import {
  getConversationModeCounts,
  getConversationWithMessages,
  listConversationsForAgent,
  setConversationMode,
} from './threads';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedAgent(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('seed failed');
  return u.id;
}

/** Seed a conversation directly so we can exercise the pending_contact gate
 * without going through the WA recorder or the web-chat widget. Mirrors the
 * seeding helper in threads.test.ts. */
async function seedConversation(opts: {
  userId: string;
  buyerJid: string;
  buyerName?: string | null;
  channel?: string;
  pendingContact?: boolean;
  mode?: 'auto' | 'awaiting_agent' | 'reply_pending_approval' | 'taken_over' | 'paused';
}): Promise<string> {
  const [conv] = await db
    .insert(conversations)
    .values({
      userId: opts.userId,
      buyerJid: opts.buyerJid,
      buyerName: opts.buyerName ?? null,
      channel: opts.channel ?? 'whatsapp',
      pendingContact: opts.pendingContact ?? false,
      mode: opts.mode ?? 'auto',
      lastMessageAt: new Date(),
    })
    .returning();
  if (!conv) throw new Error('conv seed failed');
  return conv.id;
}

describe('dashboard — pending web sessions stay invisible in recent activity', () => {
  beforeEach(async () => {
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(users);
  });

  it('recent.conversations includes a normal thread, excludes a pending web one', async () => {
    const userId = await seedAgent();
    await seedConversation({
      userId,
      buyerJid: `web:${rnd()}`,
      channel: 'web',
      pendingContact: true,
      mode: 'auto',
    });
    const normalId = await seedConversation({
      userId,
      buyerJid: '5491100000001@s.whatsapp.net',
      buyerName: 'Visible Buyer',
      mode: 'auto',
    });

    const data = await getDashboardData(userId);
    expect(data.recent.conversations.map((c) => c.id)).toEqual([normalId]);
  });

  it('recent.conversations includes a promoted (pendingContact=false) web session', async () => {
    const userId = await seedAgent();
    const promotedId = await seedConversation({
      userId,
      buyerJid: `web:${rnd()}`,
      buyerName: 'Promoted Buyer',
      channel: 'web',
      pendingContact: false,
      mode: 'auto',
    });

    const data = await getDashboardData(userId);
    expect(data.recent.conversations.map((c) => c.id)).toEqual([promotedId]);
  });

  it('awaitingReplyThreads metric does not count a pending web session', async () => {
    const userId = await seedAgent();
    // Defense-in-depth: a pending web thread must never inflate any
    // agent-facing counter, even one already narrowed by mode.
    await seedConversation({
      userId,
      buyerJid: `web:${rnd()}`,
      channel: 'web',
      pendingContact: true,
      mode: 'awaiting_agent',
    });
    await seedConversation({
      userId,
      buyerJid: '5491100000002@s.whatsapp.net',
      mode: 'awaiting_agent',
    });

    const data = await getDashboardData(userId);
    expect(data.metrics.awaitingReplyThreads).toBe(1);
  });

  const web = { source: 'web_chat' };
  const passed = { ...web, passedOn: true };
  const manual = { source: 'manual_agent' };
  it.each<[string, 'auto' | 'taken_over' | 'paused', ['in' | 'out', object][], boolean]>([
    ['passed on', 'auto', [['in', web], ['out', passed]], true],
    ['passed on, then the assistant answers another', 'auto', [['in', web], ['out', passed], ['in', web], ['out', web]], true],
    ['passed on, then answered by hand', 'auto', [['in', web], ['out', passed], ['out', manual]], false],
    ['the reply by hand never arrived', 'taken_over', [['in', web], ['out', { ...manual, deliveryState: 'failed' }]], true],
    ['the reply by hand is on its way', 'taken_over', [['in', web], ['out', { ...manual, deliveryState: 'pending' }]], false],
    ['passed on, and the reply never arrived', 'auto', [['in', web], ['out', passed], ['out', { ...manual, deliveryState: 'failed' }]], true],
    ['answered by the assistant', 'auto', [['in', web], ['out', web]], false],
    ['a message from the contact form', 'auto', [['in', { source: 'public_site_contact' }]], true],
    ['the assistant is typing on WhatsApp', 'auto', [['in', {}]], false],
    ['the buyer writes to an agent in the chat', 'taken_over', [['out', manual], ['in', web]], true],
    ['the agent had the last word', 'taken_over', [['in', web], ['out', manual]], false],
    ['a visit notice goes out meanwhile', 'taken_over', [['out', manual], ['in', {}], ['out', { source: 'viewing_notification' }]], true],
    ['leaves a number while paused', 'paused', [['in', web], ['in', { ...web, contactCapture: true }], ['out', { ...passed, contactCapture: true }]], true],
    ['thanks after an open question', 'taken_over', [['out', manual], ['in', {}], ['in', { body: 'Gracias!' }]], true],
    ['asks again with a mark', 'paused', [['out', manual], ['in', { body: '??' }]], true],
    ['the buyer says thanks', 'taken_over', [['out', manual], ['in', { ...web, body: 'Muchas gracias!!' }]], false],
  ])('counts who waits for the agent: %s', async (_, mode, rows, waits) => {
    const userId = await seedAgent();
    const conversationId = await seedConversation({ userId, buyerJid: `web:${rnd()}`, channel: 'web', mode });
    await db.insert(messages).values(
      rows.map(([direction, aiMeta], n) => ({
        conversationId,
        direction,
        bodyText: (aiMeta as { body?: string }).body ?? 'x',
        aiMeta: aiMeta as Record<string, unknown>,
        createdAt: new Date(Date.now() - 60_000 + n * 1000),
      })),
    );
    const data = await getDashboardData(userId);
    expect(data.metrics.awaitingReplyThreads).toBe(waits ? 1 : 0);
    expect(data.recent.conversations[0]!.awaitingReply).toBe(waits);
    const counts = await getConversationModeCounts(userId);
    expect(counts.needs_agent).toBe(waits ? 1 : 0);
    expect(counts.auto_answered).toBe(mode === 'auto' && !waits ? 1 : 0);
    const [item] = await listConversationsForAgent(userId, { mode: 'needs_agent' });
    expect(item?.shownMode).toBe(waits ? 'awaiting_agent' : undefined);
    expect((await getConversationWithMessages(userId, conversationId))!.shownMode).toBe(
      waits ? 'awaiting_agent' : mode,
    );
    // Answered by phone: taking the chat over settles it, also once given back.
    await setConversationMode(userId, conversationId, 'taken_over');
    expect((await getConversationWithMessages(userId, conversationId))!.shownMode).toBe('taken_over');
    await setConversationMode(userId, conversationId, 'auto');
    expect((await getConversationWithMessages(userId, conversationId))!.shownMode).toBe('auto');
  });

  it('counts a draft that waits for their OK', async () => {
    const userId = await seedAgent();
    await seedConversation({
      userId,
      buyerJid: '5491100000003@s.whatsapp.net',
      mode: 'reply_pending_approval',
    });
    const data = await getDashboardData(userId);
    expect(data.metrics.awaitingReplyThreads).toBe(1);
    expect(data.recent.conversations[0]!.awaitingReply).toBe(true);
  });

  it('lets a chat that went quiet rest', async () => {
    const userId = await seedAgent();
    const conversationId = await seedConversation({ userId, buyerJid: `web:${rnd()}`, channel: 'web', mode: 'taken_over' });
    await db.insert(messages).values({
      conversationId, direction: 'in', bodyText: 'Is it big?', createdAt: new Date(Date.now() - 8 * 86_400_000),
    });
    expect((await getDashboardData(userId)).metrics.awaitingReplyThreads).toBe(0);
  });
});

describe('dashboard — Hoy card (today data, agent-local)', () => {
  beforeEach(async () => {
    await db.delete(viewings);
    await db.delete(leads);
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(listings);
    await db.delete(users);
  });

  it('counts a viewing inside today, in the agent tz', async () => {
    const userId = await seedAgent();
    const tz = 'America/Argentina/Buenos_Aires';
    const { start, end } = localDayRange(tz);
    const soon = new Date(
      start.getTime() +
        Math.min(
          12 * 60 * 60 * 1000,
          end.getTime() - start.getTime() - 60 * 60 * 1000,
        ),
    );
    await db.insert(viewings).values({
      userId,
      startAt: soon,
      endAt: new Date(soon.getTime() + 30 * 60 * 1000),
      status: 'confirmed',
      source: 'whatsapp_ai',
      buyerName: 'Demo Buyer',
    });
    const data = await getDashboardData(userId, tz);
    expect(data.today.viewings.length).toBe(1);
    expect(data.today.viewings[0]!.buyerName).toBe('Demo Buyer');
    expect(data.today.viewings[0]!.listingLabel).toBeNull();
    expect(data.today.viewings[0]!.conversationId).toBeNull();
    expect(data.valueProof.stats).toBeDefined();
  });

  it('joins the listing label onto today viewings', async () => {
    const userId = await seedAgent();
    const tz = 'UTC';
    const { start, end } = localDayRange(tz);
    const soon = new Date(
      start.getTime() +
        Math.min(
          12 * 60 * 60 * 1000,
          end.getTime() - start.getTime() - 60 * 60 * 1000,
        ),
    );
    const [listing] = await db
      .insert(listings)
      .values({
        userId,
        slug: `dash-${rnd()}`,
        status: 'active',
        addressFull: 'Av. Callao 1234',
        addressPublicPart: 'Recoleta 3 amb',
      })
      .returning();
    if (!listing) throw new Error('listing seed failed');
    const convId = await seedConversation({
      userId,
      buyerJid: '5491100000099@s.whatsapp.net',
      buyerName: 'Camila',
    });
    await db.insert(viewings).values({
      userId,
      listingId: listing.id,
      conversationId: convId,
      startAt: soon,
      endAt: new Date(soon.getTime() + 30 * 60 * 1000),
      status: 'confirmed',
      source: 'whatsapp_ai',
      buyerName: 'Camila',
    });
    const data = await getDashboardData(userId, tz);
    expect(data.today.viewings[0]!.listingLabel).toBe('Recoleta 3 amb');
    expect(data.today.viewings[0]!.conversationId).toBe(convId);
    expect(data.today.viewings[0]!.listingId).toBe(listing.id);
  });

  it('counts overnight new leads and inbound messages since local midnight', async () => {
    const userId = await seedAgent();
    const convId = await seedConversation({
      userId,
      buyerJid: '5491100000009@s.whatsapp.net',
      buyerName: 'Lead',
    });
    await db.insert(leads).values({
      userId,
      conversationId: convId,
      buyerJid: '5491100000009@s.whatsapp.net',
    });
    await db.insert(messages).values({
      conversationId: convId,
      direction: 'in',
      bodyText: 'hola',
    });
    const data = await getDashboardData(userId, 'UTC');
    expect(data.today.overnightLeads).toBeGreaterThanOrEqual(1);
    expect(data.today.overnightMessages).toBeGreaterThanOrEqual(1);
  });
});

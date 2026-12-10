import { beforeEach, describe, expect, it } from 'vitest';
import { conversations, db, leads, listings, messages, users, viewings } from '@reeltor/db';
import { getDashboardData } from './dashboard';
import { localDayRange } from './day-range';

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
  mode?: 'auto' | 'awaiting_agent';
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

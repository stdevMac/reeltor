import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/client';
import {
  conversations,
  leads,
  listingEvents,
  listings,
  marketingPostAssets,
  marketingPosts,
  messages,
  users,
  videos,
  viewings,
  whatsappSessions,
} from '../src/schema';
import { queryCommandCenterMetrics } from '../src/admin-metrics';

vi.stubEnv('WA_TRANSPORT', 'evolution');
vi.stubEnv('EVOLUTION_API_URL', 'http://evolution.test');
vi.stubEnv('EVOLUTION_API_KEY', 'k');

const now = () => new Date();
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
const daysFromNow = (n: number) => new Date(Date.now() + n * 86_400_000);

async function seedUser(email = `${Math.random().toString(36).slice(2)}@test.local`) {
  const [u] = await db.insert(users).values({ email }).returning();
  if (!u) throw new Error('seed user failed');
  return u;
}

describe('queryCommandCenterMetrics', () => {
  beforeEach(async () => {
    await db.delete(marketingPostAssets);
    await db.delete(marketingPosts);
    await db.delete(listingEvents);
    await db.delete(messages);
    await db.delete(leads);
    await db.delete(viewings);
    await db.delete(conversations);
    await db.delete(videos);
    await db.delete(listings);
    await db.delete(whatsappSessions);
    await db.delete(users);
  });

  it('returns a cross-surface operator snapshot for the selected window', async () => {
    const older = await seedUser('older-admin-metrics@test.local');
    const fresh = await seedUser('fresh-admin-metrics@test.local');

    const [activeListing, draftListing] = await db
      .insert(listings)
      .values([
        {
          userId: fresh.id,
          slug: 'active-command-center',
          status: 'active',
          addressFull: '123 Admin St',
          isPublished: true,
          createdAt: now(),
        },
        {
          userId: fresh.id,
          slug: 'draft-command-center',
          status: 'draft',
          addressFull: '456 Admin St',
          createdAt: daysAgo(3),
        },
      ])
      .returning();
    if (!activeListing || !draftListing) throw new Error('listing seed failed');

    await db.insert(videos).values([
      {
        userId: fresh.id,
        listingId: activeListing.id,
        inputType: 'upload',
        status: 'failed',
        error: 'Veo quota',
        createdAt: now(),
      },
      {
        userId: fresh.id,
        listingId: activeListing.id,
        inputType: 'upload',
        status: 'queued',
        createdAt: minutesAgo(30),
      },
      {
        userId: older.id,
        inputType: 'upload',
        status: 'ready',
        createdAt: daysAgo(4),
      },
    ]);

    const [waConv, webConv] = await db
      .insert(conversations)
      .values([
        {
          userId: fresh.id,
          listingId: activeListing.id,
          buyerJid: 'buyer1@s.whatsapp.net',
          channel: 'whatsapp',
          mode: 'awaiting_agent',
          createdAt: now(),
        },
        {
          userId: fresh.id,
          listingId: activeListing.id,
          buyerJid: 'web:buyer2',
          channel: 'web',
          pendingContact: true,
          createdAt: now(),
        },
      ])
      .returning();
    if (!waConv || !webConv) throw new Error('conversation seed failed');

    await db.insert(messages).values([
      { conversationId: waConv.id, direction: 'in', bodyText: 'hola', createdAt: now() },
      { conversationId: waConv.id, direction: 'out', bodyText: 'hi', createdAt: now() },
      { conversationId: webConv.id, direction: 'system', bodyText: 'captured', createdAt: daysAgo(4) },
    ]);

    await db.insert(leads).values([
      {
        userId: fresh.id,
        conversationId: waConv.id,
        buyerJid: 'buyer1@s.whatsapp.net',
        state: 'qualified',
        createdAt: now(),
      },
    ]);

    await db.insert(marketingPosts).values([
      { id: randomUUID(), userId: fresh.id, listingId: activeListing.id, template: 'just_listed', status: 'scheduled', createdAt: now() },
      { id: randomUUID(), userId: fresh.id, listingId: activeListing.id, template: 'open_house', status: 'published', createdAt: daysAgo(5) },
    ]);

    await db.insert(viewings).values([
      {
        userId: fresh.id,
        listingId: activeListing.id,
        conversationId: waConv.id,
        buyerName: 'Buyer One',
        startAt: daysFromNow(1),
        endAt: new Date(daysFromNow(1).getTime() + 30 * 60_000),
        status: 'pending',
        source: 'public_page',
        createdAt: now(),
      },
      {
        userId: fresh.id,
        listingId: activeListing.id,
        conversationId: waConv.id,
        buyerName: 'Buyer Two',
        startAt: daysFromNow(2),
        endAt: new Date(daysFromNow(2).getTime() + 30 * 60_000),
        status: 'confirmed',
        source: 'whatsapp_ai',
        createdAt: daysAgo(2),
      },
    ]);

    await db.insert(whatsappSessions).values([
      {
        userId: older.id,
        workJid: '5491111111111@s.whatsapp.net',
        lastConnectedAt: now(),
      },
      {
        userId: fresh.id,
        workJid: '5491222222222@s.whatsapp.net',
        lastConnectedAt: daysAgo(1),
        lastDisconnectReason: 'webhook_error',
      },
    ]);

    const metrics = await queryCommandCenterMetrics({ since: daysAgo(1) });

    expect(metrics.users.total).toBe(2);
    expect(metrics.listings.total).toBe(2);
    expect(metrics.listings.active).toBe(1);
    expect(metrics.listings.published).toBe(1);
    expect(metrics.videos.failed).toBe(1);
    expect(metrics.videos.stuck).toBe(1);
    expect(metrics.conversations.awaitingOperator).toBe(1);
    expect(metrics.conversations.pendingContact).toBe(1);
    expect(metrics.messages.inWindow).toBe(2);
    expect(metrics.messages.inboundInWindow).toBe(1);
    expect(metrics.leads.qualified).toBe(1);
    expect(metrics.marketing.scheduled).toBe(1);
    expect(metrics.viewings.upcomingConfirmed).toBe(1);
    expect(metrics.whatsapp.connected).toBe(1);
    expect(metrics.whatsapp.disconnected).toBe(1);
  });
});

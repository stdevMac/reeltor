import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';

const START = new Date(Date.now() + 3 * 24 * 60 * 60_000);

vi.mock('@/lib/rate-limit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/rate-limit')>()),
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
}));
vi.mock('@/lib/captcha', () => ({ verifyCaptcha: vi.fn(async () => true) }));
vi.mock('@/lib/first-lead', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/first-lead')>()),
  maybeCelebrateFirstLead: vi.fn(),
}));
vi.mock('@reeltor/storage-notify/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@reeltor/storage-notify/notify')>()),
  notifyLeadArrived: vi.fn(),
}));
vi.mock('@reeltor/scheduling', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@reeltor/scheduling')>()),
  computeOpenSlots: vi.fn(async () => [{ startUtc: START }]),
}));

import { randomUUID } from 'node:crypto';
import {
  conversations,
  db,
  leads,
  listings,
  organizations,
  orgMembers,
  users,
  viewings,
} from '@reeltor/db';
import { POST } from '../src/app/api/listings/[id]/viewings/route';
import { POST as requestPOST } from '../src/app/api/listings/[id]/viewing-request/route';

describe('public slot booking', () => {
  let userId: string;
  let listingId: string;

  beforeAll(async () => {
    const [user] = await db
      .insert(users)
      .values({ email: `booking-lead-${Date.now()}@test.local` })
      .returning({ id: users.id });
    userId = user!.id;
    const [listing] = await db
      .insert(listings)
      .values({
        userId,
        slug: `booking-lead-${Date.now()}`,
        addressFull: '1 Test St',
        propertyType: 'house',
        status: 'active',
        isPublished: true,
        acceptsViewings: true,
      })
      .returning({ id: listings.id });
    listingId = listing!.id;
  });

  afterAll(async () => {
    await db.delete(viewings).where(eq(viewings.userId, userId));
    await db.delete(users).where(eq(users.id, userId));
  });

  it('puts the buyer in Leads and returns their status link', async () => {
    const res = await POST(
      new Request('http://localhost/api', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Casey Buyer',
          whatsapp: '+15125550143',
          startAt: START.toISOString(),
        }),
      }),
      { params: Promise.resolve({ id: listingId }) },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { buyerToken?: string };
    expect(body.buyerToken).toMatch(/^[a-f0-9]{32}$/);

    const rows = await db.select().from(leads).where(eq(leads.userId, userId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      listingId,
      preferences: { source: 'viewing_request', phone: '+15125550143' },
    });
  });

  it.each([true, false])(
    'shows a merged buyer as active on the lead that is left (own lead: %s)',
    async (own) => {
      const tag = `${own}-${Date.now()}`;
      const phone = own ? '+15125550144' : '+15125550145';
      const [other] = await db
        .insert(users)
        .values({ email: `booking-other-${tag}@test.local` })
        .returning();
      const orgId = randomUUID();
      await db.insert(organizations).values({
        id: orgId,
        ownerUserId: other!.id,
        name: 'Merge team',
        slug: `merge-${tag}`,
      });
      await db.insert(orgMembers).values([
        { orgId, userId: other!.id, role: 'manager', status: 'active' },
        { orgId, userId, role: 'agent', status: 'active' },
      ]);
      const [listing] = await db
        .insert(listings)
        .values({
          userId,
          orgId,
          slug: `booking-merged-${tag}`,
          addressFull: '2 Test St',
          status: 'active',
          isPublished: true,
          acceptsViewings: true,
        })
        .returning();
      const [survivor] = await db
        .insert(leads)
        .values({
          userId: own ? userId : other!.id,
          orgId,
          buyerJid: `web:${tag}`,
          dormantAt: new Date(),
        })
        .returning();
      await db.insert(leads).values({
        userId,
        orgId,
        buyerJid: `${phone.slice(1)}@s.whatsapp.net`,
        mergedIntoLeadId: survivor!.id,
        mergedAt: new Date(),
      });
      try {
        const res = await requestPOST(
          new Request('http://localhost/api', {
            method: 'POST',
            body: JSON.stringify({ name: 'Casey', phone, preferredTime: 'Friday' }),
          }),
          { params: Promise.resolve({ id: listing!.id }) },
        );
        expect(res.status).toBe(200);
        const { conversationId } = (await res.json()) as { conversationId: string };
        const rows = await db.select().from(leads).where(eq(leads.orgId, orgId));
        expect(rows).toHaveLength(2);
        const now = rows.find((l) => l.id === survivor!.id)!;
        expect(now.lastMessageAt).not.toBeNull();
        expect(now.dormantAt).toBeNull();
        // The thread goes to whoever has the lead.
        expect(now.conversationId).toBe(conversationId);
        const [thread] = await db
          .select({ userId: conversations.userId })
          .from(conversations)
          .where(eq(conversations.id, conversationId));
        expect(thread!.userId).toBe(survivor!.userId);
      } finally {
        await db.delete(leads).where(eq(leads.orgId, orgId));
        await db.delete(conversations).where(eq(conversations.orgId, orgId));
        await db.delete(listings).where(eq(listings.orgId, orgId));
        await db.delete(orgMembers).where(eq(orgMembers.orgId, orgId));
        await db.delete(organizations).where(eq(organizations.id, orgId));
        await db.delete(users).where(eq(users.id, other!.id));
      }
    },
  );
});

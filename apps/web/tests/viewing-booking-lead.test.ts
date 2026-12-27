import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';

const START = new Date(Date.now() + 3 * 24 * 60 * 60_000);

vi.mock('@/lib/rate-limit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/rate-limit')>()),
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
}));
vi.mock('@/lib/captcha', () => ({ verifyCaptcha: vi.fn(async () => true) }));
vi.mock('@/lib/first-lead', () => ({ maybeCelebrateFirstLead: vi.fn() }));
vi.mock('@reeltor/scheduling', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@reeltor/scheduling')>()),
  computeOpenSlots: vi.fn(async () => [{ startUtc: START }]),
}));

import { db, leads, listings, users, viewings } from '@reeltor/db';
import { POST } from '../src/app/api/listings/[id]/viewings/route';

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
});

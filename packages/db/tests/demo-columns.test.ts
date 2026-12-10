import { describe, it, expect, afterEach } from 'vitest';
import { db } from '../src/client';
import { users, listings } from '../src/schema';
import { eq } from 'drizzle-orm';

async function seedUser(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ email: `${Math.random().toString(36).slice(2)}@test.local` })
    .returning();
  if (!u) throw new Error('seed failed');
  return u.id;
}

describe('isDemo columns', () => {
  let createdListingIds: string[] = [];

  afterEach(async () => {
    for (const id of createdListingIds) await db.delete(listings).where(eq(listings.id, id));
    createdListingIds = [];
  });

  it('users.isDemo defaults to false and is settable', async () => {
    const id = await seedUser();
    const [row] = await db.select({ isDemo: users.isDemo }).from(users).where(eq(users.id, id));
    expect(row?.isDemo).toBe(false);

    await db.update(users).set({ isDemo: true }).where(eq(users.id, id));
    const [row2] = await db.select({ isDemo: users.isDemo }).from(users).where(eq(users.id, id));
    expect(row2?.isDemo).toBe(true);
  });

  it('listings.isDemo defaults to false and is settable', async () => {
    const userId = await seedUser();
    const [listing] = await db
      .insert(listings)
      .values({ userId, slug: `demo-${Math.random().toString(36).slice(2)}`, status: 'active', addressFull: 'Test 123', currency: 'ARS' })
      .returning();
    if (!listing) throw new Error('insert failed');
    createdListingIds.push(listing.id);
    expect(listing.isDemo).toBe(false);

    await db.update(listings).set({ isDemo: true }).where(eq(listings.id, listing.id));
    const [row] = await db.select({ isDemo: listings.isDemo }).from(listings).where(eq(listings.id, listing.id));
    expect(row?.isDemo).toBe(true);
  });
});

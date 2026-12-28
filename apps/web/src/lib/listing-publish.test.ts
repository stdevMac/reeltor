import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, listingPhotos, listings, users } from '@reeltor/db';
import { publishListing } from './listing-publish';

let userId = '';
afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
});

describe('publishListing', () => {
  it('goes live only once the listing has a public photo', async () => {
    const tag = Math.random().toString(36).slice(2);
    const [user] = await db
      .insert(users)
      .values({ email: `publish-${tag}@test.local` })
      .returning();
    userId = user!.id;
    const [listing] = await db
      .insert(listings)
      .values({ userId, slug: `l-${tag}`, addressFull: '1 Test St', status: 'active' })
      .returning();
    const isPublished = async () =>
      (await db.select().from(listings).where(eq(listings.id, listing!.id)))[0]!.isPublished;

    expect(await publishListing(listing!.id)).toBe(false);
    expect(await isPublished()).toBe(false);

    await db
      .insert(listingPhotos)
      .values({ listingId: listing!.id, r2Key: `uploads/${tag}.jpg`, orderIndex: 0, isPublic: false });
    expect(await publishListing(listing!.id)).toBe(false);

    await db
      .update(listingPhotos)
      .set({ isPublic: true })
      .where(eq(listingPhotos.listingId, listing!.id));
    for (const status of ['draft', 'held'] as const) {
      await db.update(listings).set({ status }).where(eq(listings.id, listing!.id));
      expect(await publishListing(listing!.id)).toBe(false);
    }
    await db.update(listings).set({ status: 'active' }).where(eq(listings.id, listing!.id));
    expect(await publishListing(listing!.id)).toBe(true);
    expect(await isPublished()).toBe(true);
  });
});

import { and, eq, inArray, sql } from 'drizzle-orm';
import { db, listingPhotos, listings } from '@reeltor/db';
import { PUBLISHABLE_STATUSES } from '@reeltor/listings';

/**
 * Put a listing on its public page. Refused (returns false) while it has no
 * public photo, because buyers and search engines would land on an empty page,
 * and while it is a draft or on hold, which have no page.
 * The caller has already checked that the listing is theirs.
 */
export async function publishListing(listingId: string): Promise<boolean> {
  const now = new Date();
  const published = await db
    .update(listings)
    .set({ isPublished: true, publishedAt: now, updatedAt: now })
    .where(
      and(
        eq(listings.id, listingId),
        inArray(listings.status, [...PUBLISHABLE_STATUSES]),
        sql`EXISTS (SELECT 1 FROM ${listingPhotos} WHERE ${listingPhotos.listingId} = ${listings.id} AND ${listingPhotos.isPublic})`,
      ),
    )
    .returning({ id: listings.id });
  return published.length > 0;
}

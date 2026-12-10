import { and, desc, eq } from 'drizzle-orm';
import { db, listings, agentProfile, listingPhotos, users } from '@reeltor/db';
import { isPublishable } from './visibility';
import { projectPublic, type PublicListing, type PublicListingPhoto } from './services';

/** Slug of the seeded production demo agent (see seedDemoAccount). */
export const DEMO_AGENT_SLUG = 'reeltor-demo';

/**
 * Resolve the owner userId for an agent slug, but ONLY when that owner is an
 * isDemo account. Returns null otherwise — so these queries can never be used
 * to surface a real, deliberately-hidden listing. This is the single guard that
 * keeps the "publish isDemo listings" exception contained to the demo account.
 */
async function resolveDemoOwner(agentSlug: string): Promise<string | null> {
  const [row] = await db
    .select({ userId: agentProfile.userId, isDemo: users.isDemo })
    .from(agentProfile)
    .innerJoin(users, eq(users.id, agentProfile.userId))
    .where(eq(agentProfile.slug, agentSlug));
  if (!row || !row.isDemo) return null;
  return row.userId;
}

export async function listDemoListings(agentSlug: string): Promise<PublicListing[]> {
  const userId = await resolveDemoOwner(agentSlug);
  if (!userId) return [];
  const rows = await db
    .select({ listing: listings })
    .from(listings)
    .where(and(eq(listings.userId, userId), eq(listings.isDemo, true)))
    .orderBy(desc(listings.createdAt));
  return rows.filter((r) => isPublishable(r.listing.status)).map((r) => projectPublic(r.listing));
}

export async function getDemoListingBySlug(
  agentSlug: string,
  listingSlug: string,
): Promise<PublicListing | null> {
  const userId = await resolveDemoOwner(agentSlug);
  if (!userId) return null;
  const [row] = await db
    .select({ listing: listings })
    .from(listings)
    .where(
      and(eq(listings.userId, userId), eq(listings.slug, listingSlug), eq(listings.isDemo, true)),
    );
  if (!row || !isPublishable(row.listing.status)) return null;
  return projectPublic(row.listing);
}

export async function listDemoListingPhotos(
  agentSlug: string,
  listingSlug: string,
): Promise<PublicListingPhoto[]> {
  const userId = await resolveDemoOwner(agentSlug);
  if (!userId) return [];
  const rows = await db
    .select({ photo: listingPhotos })
    .from(listingPhotos)
    .innerJoin(listings, eq(listings.id, listingPhotos.listingId))
    .where(
      and(
        eq(listings.userId, userId),
        eq(listings.slug, listingSlug),
        eq(listings.isDemo, true),
        eq(listingPhotos.isPublic, true),
      ),
    )
    .orderBy(listingPhotos.orderIndex);
  return rows.map((r) => ({
    id: r.photo.id,
    r2Key: r.photo.touchedUpR2Key ?? r.photo.r2Key,
    caption: r.photo.caption,
    roomTag: r.photo.roomTag,
    isAiEnhanced: r.photo.touchedUpR2Key !== null,
  }));
}

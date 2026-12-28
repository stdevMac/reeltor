/**
 * Load one agent's public inventory in the portal-agnostic FeedListing shape.
 *
 * The visibility rules are NOT re-implemented here. `isPubliclyServeable`
 * (active + published + not sample/demo) and `projectPublic` are the same
 * gates as booking / matching, so a sold or rented archive page never
 * re-enters a portal feed as available inventory.
 */
import { and, desc, eq, inArray } from 'drizzle-orm';
import {
  isPubliclyServeable,
  projectPublic,
  publicListingTitle,
  resolveAgentSlugLookup,
  type MarketCode,
} from '@reeltor/listings';
import type { FeedAgent, FeedListing } from '@reeltor/listings/feeds';
import {
  agentProfile,
  db,
  listingPhotos,
  listings,
  loadWhatsappPairing,
} from '@reeltor/db';
import { defaultLocale } from '@reeltor/i18n';
import { feedPhotoUrl } from '@/lib/public-cover';
import { publicListingUrlAbsolute, publicOrigin } from '@/lib/public-url';

export interface FeedBundle {
  agent: FeedAgent;
  listings: FeedListing[];
  /** True when the slug resolved through previous_slugs; caller should 308. */
  movedFrom: boolean;
  canonicalSlug: string;
  userId: string;
  enabled: boolean;
}

export async function loadFeedBundle(slug: string): Promise<FeedBundle | null> {
  const lookup = await resolveAgentSlugLookup(slug);
  if (!lookup) return null;

  const [profile] = await db
    .select({
      userId: agentProfile.userId,
      slug: agentProfile.slug,
      displayName: agentProfile.displayName,
      market: agentProfile.market,
      enabled: agentProfile.portalFeedEnabled,
    })
    .from(agentProfile)
    .where(eq(agentProfile.slug, lookup.canonicalSlug))
    .limit(1);
  if (!profile) return null;

  const agent: FeedAgent = {
    slug: profile.slug,
    displayName: profile.displayName,
    // Never on a public feed. See the plan header, correction 6.
    email: null,
    // The BUSINESS number that is already public on /u/{slug}, never the
    // agent's personal WhatsApp.
    phoneE164: (await loadWhatsappPairing(profile.userId)).publicE164,
    market: (profile.market as MarketCode | null) ?? null,
  };

  const rows = await db
    .select({ listing: listings })
    .from(listings)
    .where(eq(listings.userId, profile.userId))
    .orderBy(desc(listings.updatedAt));

  const visible = rows
    .map((r) => r.listing)
    .filter((l) => isPubliclyServeable(l));

  const photosByListing = new Map<string, string[]>();
  if (visible.length > 0) {
    const photoRows = await db
      .select({
        id: listingPhotos.id,
        listingId: listingPhotos.listingId,
        r2Key: listingPhotos.r2Key,
        touchedUpR2Key: listingPhotos.touchedUpR2Key,
      })
      .from(listingPhotos)
      .where(
        and(
          inArray(
            listingPhotos.listingId,
            visible.map((l) => l.id),
          ),
          eq(listingPhotos.isPublic, true),
        ),
      )
      .orderBy(listingPhotos.orderIndex);
    for (const p of photoRows) {
      // Served by the app: a presigned URL expires long before the next portal
      // pull, and storage needs no public address of its own this way.
      const path = feedPhotoUrl(p.listingId, p.id, p.touchedUpR2Key ?? p.r2Key);
      const list = photosByListing.get(p.listingId) ?? [];
      list.push(`${publicOrigin()}${path}`);
      photosByListing.set(p.listingId, list);
    }
  }

  const feedListings: FeedListing[] = visible.map((row) => {
    const pub = projectPublic(row);
    return {
      id: row.id,
      publicSlug: pub.publicSlug,
      publicUrl: pub.publicSlug
        ? publicListingUrlAbsolute(pub.publicSlug, defaultLocale)
        : '',
      title: publicListingTitle({
        addressPublicPart: pub.addressPublicPart,
        neighborhood: pub.neighborhood,
        propertyType: pub.propertyType,
      }),
      status: pub.status as FeedListing['status'],
      operationType: pub.operationType,
      propertyType: pub.propertyType,
      priceCents: pub.priceCents,
      currency: pub.currency,
      beds: pub.beds,
      baths: pub.baths,
      m2: pub.m2,
      // A listing without its own market follows its agent's, as on its page.
      market: pub.market ?? agent.market,
      neighborhood: pub.neighborhood,
      addressPublicPart: pub.addressPublicPart,
      descriptionLong: pub.descriptionLong,
      amenities: pub.amenities ?? [],
      lat: pub.lat,
      lng: pub.lng,
      photoUrls: photosByListing.get(row.id) ?? [],
      updatedAt: row.updatedAt.toISOString(),
    };
  });

  return {
    agent,
    listings: feedListings,
    movedFrom: lookup.movedFrom,
    canonicalSlug: lookup.canonicalSlug,
    userId: profile.userId,
    enabled: profile.enabled,
  };
}

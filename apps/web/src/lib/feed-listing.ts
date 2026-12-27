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
  workJidToE164,
  type MarketCode,
} from '@reeltor/listings';
import type { FeedAgent, FeedListing } from '@reeltor/listings/feeds';
import {
  agentProfile,
  db,
  listingPhotos,
  listings,
  whatsappSessions,
} from '@reeltor/db';
import { publicAssetUrl } from '@reeltor/storage-notify/r2';
import { defaultLocale } from '@reeltor/i18n';
import { publicListingUrlAbsolute } from '@/lib/public-url';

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
      workJid: whatsappSessions.workJid,
    })
    .from(agentProfile)
    .leftJoin(whatsappSessions, eq(whatsappSessions.userId, agentProfile.userId))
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
    phoneE164: workJidToE164(profile.workJid ?? undefined),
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
      // publicAssetUrl, never publicDownload: a presigned URL expires long
      // before the next portal pull.
      const url = publicAssetUrl(p.touchedUpR2Key ?? p.r2Key);
      if (!url) continue;
      const list = photosByListing.get(p.listingId) ?? [];
      list.push(url);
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
        slug: pub.slug,
      }),
      status: pub.status as FeedListing['status'],
      operationType: pub.operationType,
      propertyType: pub.propertyType,
      priceCents: pub.priceCents,
      currency: pub.currency,
      beds: pub.beds,
      baths: pub.baths,
      m2: pub.m2,
      market: pub.market,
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

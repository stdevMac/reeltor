import type {
  FeedAgent,
  FeedListing,
  FeedMapResult,
  FeedRecord,
  FeedRejection,
  PortalFeedMapper,
} from './types';

/**
 * The generic Realtor JSON feed: the reference implementation of
 * PortalFeedMapper and the documented contract for any portal that accepts a
 * JSON import (idealista's importer is the first target).
 *
 * Market-agnostic by construction: `markets: []` means every market, prices
 * carry their own currency, and area is always m2 (the storage unit) with the
 * consumer free to convert. Nothing here knows about any single country.
 *
 * Requirements are intentionally minimal: a public URL to link to and at least
 * one photo. Everything else is optional and simply omitted, because a JSON
 * consumer can decide for itself what it needs. Stricter portals express their
 * requirements in their own mapper.
 */
export const reeltorJsonMapper: PortalFeedMapper = {
  id: 'reeltor',
  label: 'Realtor JSON',
  format: 'json',
  contentType: 'application/json; charset=utf-8',
  markets: [],

  map(listing: FeedListing, _agent: FeedAgent): FeedMapResult {
    const rejections: FeedRejection[] = [];
    if (!listing.publicUrl) {
      rejections.push({ code: 'no_public_url', field: 'publicUrl' });
    }
    if (listing.photoUrls.length === 0) {
      rejections.push({ code: 'no_photos', field: 'photoUrls' });
    }
    if (rejections.length > 0) return { ok: false, rejections };

    const record: FeedRecord = {
      id: listing.id,
      url: listing.publicUrl,
      title: listing.title,
      status: listing.status,
      operation: listing.operationType,
      propertyType: listing.propertyType,
      priceCents: listing.priceCents,
      // Major units alongside cents: every consumer wants one or the other and
      // deriving it here removes a rounding decision from each integration.
      price:
        listing.priceCents === null ? null : Math.round(listing.priceCents) / 100,
      currency: listing.currency,
      bedrooms: listing.beds,
      bathrooms: listing.baths,
      areaM2: listing.m2 === null ? null : Math.round(listing.m2 * 10) / 10,
      market: listing.market,
      neighborhood: listing.neighborhood,
      address: listing.addressPublicPart,
      description: listing.descriptionLong,
      amenities: listing.amenities,
      latitude: listing.lat,
      longitude: listing.lng,
      photos: listing.photoUrls,
      updatedAt: listing.updatedAt,
    };
    return { ok: true, record };
  },

  render(records: FeedRecord[], agent: FeedAgent): string {
    return JSON.stringify(
      {
        version: 1,
        generatedAt: new Date().toISOString(),
        agent: {
          slug: agent.slug,
          name: agent.displayName,
          email: agent.email,
          phone: agent.phoneE164,
          market: agent.market,
        },
        count: records.length,
        listings: records,
      },
      null,
      2,
    );
  },
};

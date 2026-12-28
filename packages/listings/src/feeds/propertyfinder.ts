import { renderFeedXml, tag } from './xml';
import type {
  FeedAgent,
  FeedListing,
  FeedMapResult,
  FeedRecord,
  FeedRejection,
  PortalFeedMapper,
} from './types';

/**
 * Property Finder XML feed mapper (UAE).
 *
 * Written second on purpose: it shares the FeedListing input and the xml.ts
 * writer with Bayut but uses a completely different element vocabulary
 * (lowercase snake_case, size in m2, literal offering types). Nothing outside
 * this file changed to add it, which is the invariant the registry exists to
 * protect. Confirm the sheet during portal onboarding.
 */
const PROPERTY_TYPE_MAP: Record<string, string> = {
  apartment: 'apartment',
  house: 'villa',
  ph: 'penthouse',
  office: 'office',
  commercial: 'retail',
  warehouse: 'warehouse',
  land: 'land',
};

export const propertyfinderMapper: PortalFeedMapper = {
  id: 'propertyfinder',
  label: 'Property Finder',
  format: 'xml',
  contentType: 'application/xml; charset=utf-8',
  markets: ['UAE'],

  map(listing: FeedListing, _agent: FeedAgent): FeedMapResult {
    const rejections: FeedRejection[] = [];
    if (listing.market !== 'UAE') {
      rejections.push({ code: 'market_not_supported', field: 'market' });
    }
    if (!listing.publicUrl) rejections.push({ code: 'no_public_url', field: 'publicUrl' });
    if (listing.photoUrls.length === 0) rejections.push({ code: 'no_photos', field: 'photoUrls' });
    if (listing.priceCents === null) rejections.push({ code: 'no_price', field: 'priceCents' });
    if (!listing.propertyType) {
      rejections.push({ code: 'missing_property_type', field: 'propertyType' });
    }
    if (!listing.operationType) {
      rejections.push({ code: 'missing_operation_type', field: 'operationType' });
    }
    if (listing.m2 === null) rejections.push({ code: 'missing_area', field: 'm2' });
    if (rejections.length > 0) return { ok: false, rejections };

    const record: FeedRecord = {
      reference_number: listing.id,
      // Property Finder takes the literal operation word, not a code.
      offering_type:
        listing.operationType === 'temporary' ? 'rent' : listing.operationType,
      property_type: PROPERTY_TYPE_MAP[listing.propertyType ?? ''] ?? 'apartment',
      price: Math.round(listing.priceCents! / 100),
      currency: listing.currency,
      title_en: listing.title,
      description_en: listing.descriptionLong,
      community: listing.neighborhood,
      sub_community: listing.addressPublicPart,
      bedroom: listing.beds,
      bathroom: listing.baths === null ? null : Math.floor(listing.baths),
      // Property Finder accepts m2 directly, so no conversion here.
      size: Math.round(listing.m2!),
      geopoint: { latitude: listing.lat, longitude: listing.lng },
      photo: { url: listing.photoUrls },
      listing_url: listing.publicUrl,
      last_update: listing.updatedAt,
    };
    return { ok: true, record };
  },

  render(records: FeedRecord[], agent: FeedAgent): string {
    const header =
      tag('agent_name', agent.displayName) +
      tag('agent_email', agent.email) +
      tag('agent_phone', agent.phoneE164);
    return renderFeedXml('list', 'property', records, header);
  },
};

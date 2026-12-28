import { M2_TO_SQFT } from '../markets';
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
 * Bayut XML feed mapper (UAE).
 *
 * ELEMENT NAMES FOLLOW BAYUT'S PUBLISHED FEED SHEET and are the ONLY thing in
 * the codebase that knows them. Portals revise their sheets; when that happens
 * this file changes and nothing else does. That is the contract of
 * PortalFeedMapper.
 *
 * Bayut is a sqft market, so Size converts from the stored m2 using the same
 * exact constant the public UI uses (markets.ts M2_TO_SQFT). We never store
 * sqft; converting at the boundary keeps one storage unit for every market.
 */
const PROPERTY_TYPE_MAP: Record<string, string> = {
  apartment: 'AP',
  house: 'VH',
  ph: 'PH',
  office: 'OF',
  commercial: 'SH',
  warehouse: 'WH',
  land: 'LA',
};

export const bayutMapper: PortalFeedMapper = {
  id: 'bayut',
  label: 'Bayut',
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
    if (listing.beds === null) rejections.push({ code: 'missing_bedrooms', field: 'beds' });
    // Bayut drops thin descriptions at ingest; catching it here turns a silent
    // portal-side drop into a fixable line on the Feed health page.
    if (!listing.descriptionLong || listing.descriptionLong.trim().length < 30) {
      rejections.push({ code: 'missing_description', field: 'descriptionLong' });
    }
    if (rejections.length > 0) return { ok: false, rejections };

    const record: FeedRecord = {
      Reference_Number: listing.id,
      Offering_Type: listing.operationType === 'sale' ? 'RS' : 'RR',
      Property_Type: PROPERTY_TYPE_MAP[listing.propertyType ?? ''] ?? 'AP',
      Price: Math.round(listing.priceCents! / 100),
      Price_Currency: listing.currency,
      Locality: listing.neighborhood,
      Sub_Locality: listing.addressPublicPart,
      Title_EN: listing.title,
      Description_EN: listing.descriptionLong,
      Bedrooms: listing.beds,
      Bathrooms: listing.baths === null ? null : Math.floor(listing.baths),
      Size: Math.round(listing.m2! * M2_TO_SQFT),
      Latitude: listing.lat,
      Longitude: listing.lng,
      Portal_URL: listing.publicUrl,
      Images: { Image: listing.photoUrls },
      Last_Updated: listing.updatedAt,
    };
    return { ok: true, record };
  },

  render(records: FeedRecord[], agent: FeedAgent): string {
    const header =
      tag('Agent_Name', agent.displayName) +
      tag('Agent_Email', agent.email) +
      tag('Agent_Phone', agent.phoneE164);
    return renderFeedXml('Properties', 'Property', records, header);
  },
};

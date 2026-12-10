import type { MarketCode } from '../markets';

export type FeedFormat = 'xml' | 'json';

/**
 * The market-agnostic listing shape every portal mapper consumes. Built from
 * the SAME projectPublic() output the public listing page uses, so a field an
 * agent marked private is already null here and can never leak into a feed.
 */
export interface FeedListing {
  id: string;
  publicSlug: string | null;
  /** Absolute, locale-prefixed public page URL. Empty when unpublished. */
  publicUrl: string;
  title: string;
  status: 'active' | 'pending' | 'sold' | 'rented';
  operationType: 'sale' | 'rent' | 'temporary' | null;
  propertyType: string | null;
  priceCents: number | null;
  currency: string | null;
  beds: number | null;
  baths: number | null;
  m2: number | null;
  market: MarketCode | null;
  neighborhood: string | null;
  addressPublicPart: string | null;
  descriptionLong: string | null;
  amenities: string[];
  lat: number | null;
  lng: number | null;
  /** Absolute, non-expiring photo URLs (R2 public base). Ordered. */
  photoUrls: string[];
  updatedAt: string;
}

export interface FeedAgent {
  slug: string;
  displayName: string;
  email: string | null;
  phoneE164: string | null;
  market: MarketCode | null;
}

/**
 * Why a listing did not make it into a portal feed. Every code is rendered on
 * the Feed health page next to the listing, which is the whole differentiator:
 * no competitor tells an agent WHY the portal will not take a property.
 */
export const FEED_REJECTION_CODES = [
  'not_published',
  'no_public_url',
  'no_photos',
  'no_price',
  'missing_property_type',
  'missing_operation_type',
  'missing_area',
  'missing_bedrooms',
  'missing_description',
  'market_not_supported',
] as const;

export type FeedRejectionCode = (typeof FEED_REJECTION_CODES)[number];

export interface FeedRejection {
  code: FeedRejectionCode;
  /** The FeedListing field the portal wanted, for a precise UI hint. */
  field?: keyof FeedListing;
}

export type FeedRecord = Record<string, unknown>;

export type FeedMapResult =
  | { ok: true; record: FeedRecord }
  | { ok: false; rejections: FeedRejection[] };

/**
 * A portal integration is exactly this object plus one line in registry.ts.
 * No shared code changes when a portal is added, which is the whole point:
 * the feed endpoint, the health page and the tests are all portal-agnostic.
 */
export interface PortalFeedMapper {
  readonly id: string;
  readonly label: string;
  readonly format: FeedFormat;
  readonly contentType: string;
  /**
   * Markets this portal accepts. EMPTY MEANS EVERY MARKET (the generic mapper).
   * Never hardcode a market anywhere else.
   */
  readonly markets: readonly MarketCode[];
  map(listing: FeedListing, agent: FeedAgent): FeedMapResult;
  render(records: FeedRecord[], agent: FeedAgent): string;
}

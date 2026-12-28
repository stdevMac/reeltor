export type Lang = 'en' | 'es' | 'pt';

export interface ListingMeta {
  address: string;
  city?: string;
  country?: string;
  price: string;
  /** Absent when unknown: the narration then names no operation. */
  operationType?: 'sale' | 'rent' | 'temporary';
  currency?: string;
  beds?: number;
  baths?: number;
  sqft?: number;
  sqm?: number;
  brokerage?: string;
  agentName?: string;
  neighborhood?: string;
  propertyType?: string;
  expensasCents?: number;
  m2Covered?: number;
  parkingSpots?: number;
  floor?: string;
  age?: string;
  orientation?: string;
  disposition?: string;
  amenities?: string[];
  descriptionLong?: string;
}

export interface IngestResult {
  photos: string[];
  listingMeta: ListingMeta;
}

export interface ClipResult {
  localPath: string;
  durationSeconds: number;
  warnings: string[];
}

export type Vibe = 'cinematic' | 'warm' | 'modern';

export interface AgentCard {
  displayName: string;
  email: string;
  phone?: string;
  brandName?: string;
  avatarPng?: Buffer;
  brandLogoPng?: Buffer;
  primaryColor?: string;
}

export interface ScrapedListing {
  /** Listing headline (e.g. the ld+json `name`), used to seed the form title. */
  title?: string;
  address?: string;
  addressPublicPart?: string;
  neighborhood?: string;
  propertyType?: 'apartment' | 'house' | 'ph' | 'land' | 'office' | 'commercial' | 'warehouse';
  operationType?: 'sale' | 'rent' | 'temporary';
  priceCents?: number;
  currency?: string;
  expensasCents?: number;
  /** Recurring/one-off ownership fees the source exposed (community, tax, etc.).
   *  Supersedes the AR-only `expensasCents` for non-AR markets. */
  fees?: Array<{ key: string; amountCents: number; currency: string; cadence: 'monthly' | 'annual' }>;
  beds?: number;
  baths?: number;
  m2?: number;
  m2Covered?: number;
  parkingSpots?: number;
  floor?: string;
  age?: string;
  orientation?: string;
  disposition?: string;
  amenities?: string[];
  descriptionLong?: string;
  /**
   * Map pin, when the source page exposes it directly (e.g. a schema.org
   * `geo` block). Both required as a pair. When absent, the worker geocodes
   * the address as a fallback. Validated to lat∈[-90,90], lng∈[-180,180].
   */
  lat?: number;
  lng?: number;
  photos: string[];
  source: string;
}

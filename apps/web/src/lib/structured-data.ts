import { amenityLabels } from '@reeltor/i18n';
// Dependency-free `/public-title` subpath, not the package root: this module
// is reached by client _jsonld components, and the root barrel pulls in
// @reeltor/db (postgres), which cannot be bundled for the browser.
import { M2_TO_SQFT, roundM2 } from '@/lib/format-area';
import { publicListingTitle } from '@reeltor/listings/public-title';

// schema.org JSON-LD builders for Realtor's two public surfaces:
// the agent profile (/u/<slug>) and the listing detail
// (/u/<slug>/listings/<listingSlug>).
//
// WHY: search engines render rich results (price, beds, baths, agent
// portrait) only when a structured block is present alongside the human
// HTML. For a real-estate site this is the single highest-leverage free
// SEO move — Google has shipped property-card SERP cards for the better
// part of a decade.
//
// L2 (UX-REVIEW-2026-05-23) — the listing block is multi-typed
// `["Product", "RealEstateListing"]` so handlers that hunt for Product
// (Google Shopping, e-commerce parsers) keep working AND crawlers that
// recognise the real-estate vocabulary (RealEstateListing is a valid
// schema.org type since 2021) get the more specific signal. The legacy
// `additionalType` URL is kept as defence in depth for older parsers.
//
// The builders are pure functions over already-projected DB shapes —
// never raw user input — so embedding their JSON.stringify output in a
// <script type="application/ld+json"> tag is safe by construction. The
// only escape consideration is the literal substring "</script>"
// appearing inside a string field (display name, bio, description).
// React's default rendering of a string child of <script> would not
// escape it, so the wrapper component (_jsonld.tsx) ALSO replaces
// "</" with "<\\/" before injecting the JSON — defence in depth.

export interface AgentProfileForJsonLd {
  displayName: string;
  bio: string | null;
  specialty: string | null;
  city: string | null;
  avatarUrlAbsolute: string | null;
  telephone?: string | null;
  instagramHandle?: string | null;
  tiktokHandle?: string | null;
  organizationName?: string | null;
  languages?: string[] | null;
  areasServed?: string[] | null;
}

export interface ListingForJsonLd {
  slug: string;
  addressPublicPart: string | null;
  neighborhood: string | null;
  propertyType: string | null;
  descriptionLong: string | null;
  priceCents: number | null;
  currency: string | null;
  beds: number | null;
  baths: number | null;
  m2: number | null;
  status: string;
  operationType?: string | null;
  market?: string | null;
  areaUnit?: 'm2' | 'sqft' | null;
  lat?: number | null;
  lng?: number | null;
  amenities?: string[] | null;
  parkingSpots?: number | null;
  floor?: string | null;
  createdAt?: Date | string | null;
  updatedAt?: Date | string | null;
  agentUrl?: string | null;
}

export interface AgentJsonLd {
  '@context': 'https://schema.org';
  '@type': ['Person', 'RealEstateAgent'];
  name: string;
  url: string;
  image?: string;
  description?: string;
  areaServed?: string | string[];
  jobTitle?: string;
  telephone?: string;
  knowsLanguage?: string[];
  sameAs?: string[];
  worksFor: {
    '@type': 'Organization';
    name: string;
  };
}

export interface ListingJsonLd {
  '@context': 'https://schema.org';
  '@type': ['Product', 'RealEstateListing'] | ['Product', 'RealEstateListing', string];
  additionalType: 'https://schema.org/RealEstateListing';
  name: string;
  url: string;
  description?: string;
  image?: string[];
  datePosted?: string;
  dateModified?: string;
  offers?: {
    '@type': 'Offer';
    price: string;
    priceCurrency: string;
    availability: string;
    url: string;
    businessFunction?: string;
    seller?: {
      '@type': 'RealEstateAgent';
      name: string;
      url?: string;
      telephone?: string;
      image?: string;
    };
  };
  floorSize?: {
    '@type': 'QuantitativeValue';
    value: number;
    unitCode: 'MTK' | 'FTK';
  };
  numberOfBedrooms?: number;
  numberOfRooms?: number;
  numberOfBathroomsTotal?: number;
  amenityFeature?: {
    '@type': 'LocationFeatureSpecification';
    name: string;
    value: boolean;
  }[];
  geo?: {
    '@type': 'GeoCoordinates';
    latitude: number;
    longitude: number;
  };
  address?: {
    '@type': 'PostalAddress';
    streetAddress?: string;
    addressLocality?: string;
    addressRegion?: string;
    addressCountry?: string;
  };
  brand?: {
    '@type': 'Person';
    name: string;
  };
}

const MARKET_TO_ISO_COUNTRY: Record<string, string> = {
  AR: 'AR',
  BR: 'BR',
  US: 'US',
  UAE: 'AE',
  AE: 'AE',
};

export function agentJsonLd(
  profile: AgentProfileForJsonLd,
  urlAbsolute: string,
): AgentJsonLd {
  const orgName = profile.organizationName?.trim() || 'Realtor';
  const obj: AgentJsonLd = {
    '@context': 'https://schema.org',
    '@type': ['Person', 'RealEstateAgent'],
    name: profile.displayName,
    url: urlAbsolute,
    worksFor: { '@type': 'Organization', name: orgName },
  };
  if (profile.avatarUrlAbsolute) obj.image = profile.avatarUrlAbsolute;
  if (profile.bio) obj.description = profile.bio;
  const areas = [
    ...(profile.areasServed ?? []).map((a) => a.trim()).filter(Boolean),
    ...(profile.city?.trim() ? [profile.city.trim()] : []),
  ];
  const uniqueAreas = Array.from(new Set(areas));
  if (uniqueAreas.length === 1) obj.areaServed = uniqueAreas[0];
  else if (uniqueAreas.length > 1) obj.areaServed = uniqueAreas;
  if (profile.specialty) obj.jobTitle = profile.specialty;
  if (profile.telephone) obj.telephone = profile.telephone;
  if (profile.languages && profile.languages.length > 0) {
    obj.knowsLanguage = profile.languages;
  }
  const sameAs: string[] = [];
  if (profile.instagramHandle) sameAs.push(`https://instagram.com/${profile.instagramHandle.replace(/^@/, '')}`);
  if (profile.tiktokHandle) {
    const h = profile.tiktokHandle.startsWith('@') ? profile.tiktokHandle : `@${profile.tiktokHandle}`;
    sameAs.push(`https://www.tiktok.com/${h}`);
  }
  if (sameAs.length) obj.sameAs = sameAs;
  return obj;
}

// Maps the internal propertyType enum values to schema.org residential/
// commercial subtypes. Returns null when there is no meaningful mapping
// (the @type array stays as ['Product','RealEstateListing']).
//
// schema.org residential types: Apartment, House, SingleFamilyResidence, etc.
// schema.org does NOT have CommercialProperty — use Place for non-residential.
export function propertyTypeToSchema(propertyType: string): string | null {
  switch (propertyType) {
    case 'apartment': return 'Apartment';
    case 'house':     return 'House';
    case 'ph':        return 'Apartment'; // penthouse → nearest schema.org type
    case 'office':    return 'Place';
    case 'commercial':return 'Place';
    case 'warehouse': return 'Place';
    case 'land':      return 'Place';
    default:          return null;
  }
}

// schema.org Offer availability vocab. We map our internal listing
// status to the closest schema.org URL so SERP cards render the right
// chip (e.g. "Sold").
function mapAvailability(status: string): string {
  switch (status) {
    case 'active':
      return 'https://schema.org/InStock';
    case 'pending':
      return 'https://schema.org/LimitedAvailability';
    case 'sold':
    case 'rented':
      return 'https://schema.org/SoldOut';
    case 'archived':
    case 'draft':
      return 'https://schema.org/Discontinued';
    default:
      return 'https://schema.org/InStock';
  }
}

function mapBusinessFunction(operationType: string | null | undefined): string | undefined {
  switch (operationType) {
    case 'sale':
      return 'http://purl.org/goodrelations/v1#Sell';
    case 'rent':
    case 'temporary':
      return 'http://purl.org/goodrelations/v1#LeaseOut';
    default:
      return undefined;
  }
}

function toIsoDate(value: Date | string | null | undefined): string | undefined {
  if (!value) return undefined;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

export function listingJsonLd(
  listing: ListingForJsonLd,
  agent: AgentProfileForJsonLd,
  photoUrlsAbsolute: string[],
  urlAbsolute: string,
  locale?: string,
): ListingJsonLd {
  // Name: use the safe public title — never addressFull (private field).
  // publicListingTitle follows: addressPublicPart → "<PropType> in <neighborhood>"
  // → neighborhood → a generic label.  The full address is attached
  // separately under `address` only when the agent has made it public.
  const name = publicListingTitle(listing, locale);

  const subtype = listing.propertyType ? propertyTypeToSchema(listing.propertyType) : null;
  const type: ListingJsonLd['@type'] = subtype
    ? ['Product', 'RealEstateListing', subtype]
    : ['Product', 'RealEstateListing'];

  const obj: ListingJsonLd = {
    '@context': 'https://schema.org',
    '@type': type,
    additionalType: 'https://schema.org/RealEstateListing',
    name,
    url: urlAbsolute,
    brand: { '@type': 'Person', name: agent.displayName },
  };

  if (listing.descriptionLong) obj.description = listing.descriptionLong;
  if (photoUrlsAbsolute.length > 0) obj.image = photoUrlsAbsolute;

  const datePosted = toIsoDate(listing.createdAt);
  if (datePosted) obj.datePosted = datePosted;
  const dateModified = toIsoDate(listing.updatedAt);
  if (dateModified) obj.dateModified = dateModified;

  if (listing.priceCents !== null) {
    const currency = (listing.currency ?? 'USD').toUpperCase();
    const businessFunction = mapBusinessFunction(listing.operationType);
    const seller: NonNullable<NonNullable<ListingJsonLd['offers']>['seller']> = {
      '@type': 'RealEstateAgent',
      name: agent.displayName,
    };
    if (listing.agentUrl) seller.url = listing.agentUrl;
    if (agent.telephone) seller.telephone = agent.telephone;
    if (agent.avatarUrlAbsolute) seller.image = agent.avatarUrlAbsolute;

    obj.offers = {
      '@type': 'Offer',
      // schema.org Offer.price is a string in major units (no separators).
      price: (listing.priceCents / 100).toFixed(0),
      priceCurrency: currency,
      availability: mapAvailability(listing.status),
      url: urlAbsolute,
      ...(businessFunction ? { businessFunction } : {}),
      seller,
    };
  }

  if (listing.m2 !== null) {
    const useSqft = listing.areaUnit === 'sqft';
    obj.floorSize = {
      '@type': 'QuantitativeValue',
      value: useSqft ? Math.round(listing.m2 * M2_TO_SQFT) : roundM2(listing.m2),
      unitCode: useSqft ? 'FTK' : 'MTK',
    };
  }
  if (listing.beds !== null) {
    obj.numberOfBedrooms = listing.beds;
    obj.numberOfRooms = listing.beds;
  }
  if (listing.baths !== null) obj.numberOfBathroomsTotal = listing.baths;

  const cleanAmenities = amenityLabels(listing.amenities, locale ?? 'en');
  if (cleanAmenities.length > 0) {
    obj.amenityFeature = cleanAmenities.map((amenity) => ({
      '@type': 'LocationFeatureSpecification',
      name: amenity,
      value: true,
    }));
  }

  if (
    typeof listing.lat === 'number' &&
    typeof listing.lng === 'number' &&
    Number.isFinite(listing.lat) &&
    Number.isFinite(listing.lng)
  ) {
    obj.geo = {
      '@type': 'GeoCoordinates',
      latitude: listing.lat,
      longitude: listing.lng,
    };
  }

  // PostalAddress is omitted if we have nothing to put in it — empty
  // schema blocks confuse Google's rich-results parser.
  // streetAddress uses only addressPublicPart (never addressFull — private).
  const isoCountry = listing.market
    ? MARKET_TO_ISO_COUNTRY[listing.market.toUpperCase()]
    : undefined;
  const locality = listing.neighborhood?.trim() || agent.city?.trim() || null;
  const region =
    listing.neighborhood?.trim() && agent.city?.trim() && listing.neighborhood.trim() !== agent.city.trim()
      ? agent.city.trim()
      : null;
  const hasAddress = Boolean(listing.addressPublicPart || locality || isoCountry);
  if (hasAddress) {
    obj.address = { '@type': 'PostalAddress' };
    if (listing.addressPublicPart) obj.address.streetAddress = listing.addressPublicPart;
    if (locality) obj.address.addressLocality = locality;
    if (region) obj.address.addressRegion = region;
    if (isoCountry) obj.address.addressCountry = isoCountry;
  }

  return obj;
}

// ── Builder 1: VideoObject ────────────────────────────────────────────────────
// Used on /v/<id> listing-video pages. thumbnailUrl is always an array per
// the schema.org VideoObject spec (though a single-element array is fine).
export interface VideoForJsonLd {
  name: string;
  description: string;
  thumbnailUrl: string;
  uploadDate: string;
  contentUrl?: string;
  embedUrl?: string;
  duration?: string;
  encodingFormat?: string;
}

export function videoObjectJsonLd(v: VideoForJsonLd): Record<string, unknown> {
  const obj: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'VideoObject',
    name: v.name,
    description: v.description,
    thumbnailUrl: [v.thumbnailUrl],
    uploadDate: v.uploadDate,
  };
  if (v.contentUrl) obj.contentUrl = v.contentUrl;
  if (v.embedUrl) obj.embedUrl = v.embedUrl;
  if (v.duration) obj.duration = v.duration;
  if (v.encodingFormat) obj.encodingFormat = v.encodingFormat;
  return obj;
}

// ── Builder 2: Organization ───────────────────────────────────────────────────
// Emitted on the homepage / marketing surfaces. No SearchAction — Sitelinks
// Search Box was retired by Google in November 2024.
export function organizationJsonLd(
  host: string,
  opts?: {
    brand?: string;
    supportEmail?: string | null;
    logoUrl?: string | null;
    areaServed?: string[];
  },
): Record<string, unknown> {
  const brand = opts?.brand?.trim() || 'Realtor';
  const supportEmail = opts?.supportEmail?.trim() || null;
  const logo = opts?.logoUrl?.trim()
    ? opts.logoUrl.trim().startsWith('http')
      ? opts.logoUrl.trim()
      : `${host.replace(/\/$/, '')}${opts.logoUrl.trim().startsWith('/') ? '' : '/'}${opts.logoUrl.trim()}`
    : `${host.replace(/\/$/, '')}/icon-512.png`;
  const obj: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: brand,
    url: host,
    logo,
  };
  if (opts?.areaServed && opts.areaServed.length > 0) {
    obj.areaServed = opts.areaServed;
  }
  if (supportEmail) {
    obj.contactPoint = {
      '@type': 'ContactPoint',
      email: supportEmail,
      contactType: 'customer support',
    };
  }
  return obj;
}

// ── Builder 3: WebSite ────────────────────────────────────────────────────────
// No potentialAction/SearchAction — the rich result type was retired Nov 2024.
export function websiteJsonLd(
  host: string,
  opts?: { brand?: string; description?: string },
): Record<string, unknown> {
  const brand = opts?.brand?.trim() || 'Realtor';
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: brand,
    url: host,
    ...(opts?.description ? { description: opts.description } : {}),
    inLanguage: ['es-AR', 'en', 'pt-BR'],
  };
}

// ── Builder 4: SoftwareApplication ───────────────────────────────────────────
// Apache-2.0 open-source self-hosted platform ($0 default stack).
export function softwareApplicationJsonLd(
  host: string,
  opts?: { brand?: string },
): Record<string, unknown> {
  const brand = opts?.brand?.trim() || 'Realtor';
  return {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: brand,
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'Web',
    url: host,
    isAccessibleForFree: true,
    license: 'https://www.apache.org/licenses/LICENSE-2.0',
    offers: {
      '@type': 'Offer',
      price: '0',
      priceCurrency: 'USD',
    },
  };
}

// ── Builder 5: FAQPage ────────────────────────────────────────────────────────
// Note: FAQPage rich result is still supported (unlike SearchAction).
// Each item maps directly to a Question + Answer pair.
export function faqPageJsonLd(items: { q: string; a: string }[]): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: items.map((it) => ({
      '@type': 'Question',
      name: it.q,
      acceptedAnswer: { '@type': 'Answer', text: it.a },
    })),
  };
}

// ── Builder 6: BreadcrumbList ─────────────────────────────────────────────────
// `url` is optional — the last crumb in a trail often has no target.
export function breadcrumbJsonLd(
  items: { name: string; url?: string }[],
): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((it, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: it.name,
      ...(it.url ? { item: it.url } : {}),
    })),
  };
}

// ── Builder 7: ItemList ───────────────────────────────────────────────────────
// Used on agent storefronts (listing inventory) and multi-agent directories so
// search engines and answer engines parse the full collection graph in one pass.
export function itemListJsonLd(
  name: string,
  items: { name: string; url: string; image?: string | null }[],
): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name,
    numberOfItems: items.length,
    itemListElement: items.map((it, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: it.name,
      url: it.url,
      ...(it.image ? { image: it.image } : {}),
    })),
  };
}

// ── Builder 8: Article ────────────────────────────────────────────────────────
// Used on /help/[slug] documentation and guide pages for SEO & AEO citability.
export function articleJsonLd(input: {
  headline: string;
  description: string;
  url: string;
  inLanguage: string;
  publisherName: string;
  publisherUrl: string;
}): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: input.headline,
    description: input.description,
    url: input.url,
    inLanguage: input.inLanguage,
    publisher: {
      '@type': 'Organization',
      name: input.publisherName,
      url: input.publisherUrl,
    },
  };
}

// Serialise a JSON-LD object for safe embedding inside a <script
// type="application/ld+json"> tag. Two precautions:
//   1. JSON.stringify never produces an unescaped `<` itself, but a
//      literal `</script>` substring inside a string field would break
//      out of the script element. Escape every `<` to its unicode form.
//   2. U+2028 / U+2029 break older JSON parsers; escape them too.
export function serializeJsonLd(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

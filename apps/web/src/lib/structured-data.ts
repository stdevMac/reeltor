// Dependency-free `/public-title` subpath, not the package root: this module
// is reached by client _jsonld components, and the root barrel pulls in
// @reeltor/db (postgres), which cannot be bundled for the browser.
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
}

export interface AgentJsonLd {
  '@context': 'https://schema.org';
  '@type': ['Person', 'RealEstateAgent'];
  name: string;
  url: string;
  image?: string;
  description?: string;
  areaServed?: string;
  jobTitle?: string;
  telephone?: string;
  sameAs?: string[];
  worksFor: {
    '@type': 'Organization';
    name: 'Realtor';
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
  offers?: {
    '@type': 'Offer';
    price: string;
    priceCurrency: string;
    availability: string;
    url: string;
  };
  floorSize?: {
    '@type': 'QuantitativeValue';
    value: number;
    unitCode: 'MTK';
  };
  numberOfRooms?: number;
  numberOfBathroomsTotal?: number;
  address?: {
    '@type': 'PostalAddress';
    streetAddress?: string;
    addressLocality?: string;
  };
  brand?: {
    '@type': 'Person';
    name: string;
  };
}

export function agentJsonLd(
  profile: AgentProfileForJsonLd,
  urlAbsolute: string,
): AgentJsonLd {
  const obj: AgentJsonLd = {
    '@context': 'https://schema.org',
    '@type': ['Person', 'RealEstateAgent'],
    name: profile.displayName,
    url: urlAbsolute,
    worksFor: { '@type': 'Organization', name: 'Realtor' },
  };
  if (profile.avatarUrlAbsolute) obj.image = profile.avatarUrlAbsolute;
  if (profile.bio) obj.description = profile.bio;
  if (profile.city) obj.areaServed = profile.city;
  if (profile.specialty) obj.jobTitle = profile.specialty;
  if (profile.telephone) obj.telephone = profile.telephone;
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
      return 'https://schema.org/SoldOut';
    case 'archived':
    case 'draft':
    default:
      return 'https://schema.org/InStock';
  }
}

export function listingJsonLd(
  listing: ListingForJsonLd,
  agent: AgentProfileForJsonLd,
  photoUrlsAbsolute: string[],
  urlAbsolute: string,
): ListingJsonLd {
  // Name: use the safe public title — never addressFull (private field).
  // publicListingTitle follows: addressPublicPart → "<PropType> in <neighborhood>"
  // → neighborhood → prettified slug.  The full address is attached
  // separately under `address` only when the agent has made it public.
  const name = publicListingTitle(listing);

  const subtype = listing.propertyType ? propertyTypeToSchema(listing.propertyType) : null;
  const type: ListingJsonLd['@type'] = subtype
    ? ['Product', 'RealEstateListing', subtype]
    : ['Product', 'RealEstateListing'];

  const obj: ListingJsonLd = {
    '@context': 'https://schema.org',
    // Multi-typed so Product-aware parsers and RealEstateListing-aware
    // parsers both pick the block up; see header comment for context.
    // When a residential/commercial subtype is available, it is appended
    // as a third entry so type-specific parsers also recognise the block.
    '@type': type,
    additionalType: 'https://schema.org/RealEstateListing',
    name,
    url: urlAbsolute,
    brand: { '@type': 'Person', name: agent.displayName },
  };

  if (listing.descriptionLong) obj.description = listing.descriptionLong;
  if (photoUrlsAbsolute.length > 0) obj.image = photoUrlsAbsolute;

  if (listing.priceCents !== null) {
    const currency = (listing.currency ?? 'USD').toUpperCase();
    obj.offers = {
      '@type': 'Offer',
      // schema.org Offer.price is a string in major units (no separators).
      price: (listing.priceCents / 100).toFixed(0),
      priceCurrency: currency,
      availability: mapAvailability(listing.status),
      url: urlAbsolute,
    };
  }

  if (listing.m2 !== null) {
    obj.floorSize = {
      '@type': 'QuantitativeValue',
      value: listing.m2,
      unitCode: 'MTK', // UN/CEFACT code for square metre
    };
  }
  if (listing.beds !== null) obj.numberOfRooms = listing.beds;
  if (listing.baths !== null) obj.numberOfBathroomsTotal = listing.baths;

  // PostalAddress is omitted if we have nothing to put in it — empty
  // schema blocks confuse Google's rich-results parser.
  // streetAddress uses only addressPublicPart (never addressFull — private).
  const hasAddress =
    listing.addressPublicPart !== null ||
    agent.city !== null;
  if (hasAddress) {
    obj.address = { '@type': 'PostalAddress' };
    if (listing.addressPublicPart) obj.address.streetAddress = listing.addressPublicPart;
    if (agent.city) obj.address.addressLocality = agent.city;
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
  return obj;
}

// ── Builder 2: Organization ───────────────────────────────────────────────────
// Emitted on the homepage / root layout. No SearchAction — Sitelinks Search
// Box was retired by Google in November 2024.
export function organizationJsonLd(
  host: string,
  opts?: { brand?: string; supportEmail?: string | null },
): Record<string, unknown> {
  const brand = opts?.brand?.trim() || 'Realtor';
  const supportEmail = opts?.supportEmail?.trim() || null;
  const obj: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: brand,
    url: host,
    logo: `${host}/icon-512.png`,
    areaServed: ['AR', 'BR', 'AE', 'US'],
  };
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
export function websiteJsonLd(host: string): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: 'Realtor',
    url: host,
    inLanguage: ['es-AR', 'en', 'pt-BR'],
  };
}

// ── Builder 4: SoftwareApplication ───────────────────────────────────────────
// No aggregateRating — manual-action risk until genuine third-party reviews
// exist on a major review platform.
export function softwareApplicationJsonLd(host: string): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'Realtor',
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'Web',
    url: host,
    // Two genuinely priced tiers (Solo / Pro). The "Custom" tier is
    // "Talk to us", not a fixed-price offer, so it's excluded from offerCount.
    // lowPrice mirrors the lowest per-month price shown on /pricing (Solo
    // annual: $590/yr = $49.17/mo, B1); highPrice is Pro monthly.
    offers: {
      '@type': 'AggregateOffer',
      priceCurrency: 'USD',
      offerCount: 2,
      lowPrice: '49.17',
      highPrice: '179',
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

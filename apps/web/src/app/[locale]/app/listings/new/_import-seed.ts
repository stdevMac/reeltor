import type { Listing } from '@reeltor/db';
import {
  getMarketProfile,
  publicListingTitle,
  type MarketCode,
} from '@reeltor/listings';

// Map the scraped listing_imports payload into a Partial<Listing> the form can
// pre-fill from. Kept in its own module (not co-located in page.tsx) so it can
// be unit-tested without dragging the page's server-only imports (auth, etc.)
// into the test runner. It's purely a UI mapping concern — the API/service
// layer talks in IngestResult shapes; the form talks in Listing shapes.
export function importPayloadToFormSeed(
  payload: unknown,
  options?: {
    atListingCap?: boolean;
    /** Used for the currency when the import itself carries no market. */
    workspaceMarket?: MarketCode | null;
    /** Language of a title made up from the property type and place. */
    locale?: string;
  },
): (Partial<Listing> & { title?: string | null }) | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  const meta = (p.listingMeta as Record<string, unknown> | undefined) ?? {};
  const marketCode = (meta.market as MarketCode | undefined) ?? null;
  const address =
    (meta.address as string | undefined) ??
    (meta.addressFull as string | undefined);
  // priceCents: prefer an explicit numeric `priceCents` field; otherwise
  // try to extract a number from the human-readable `price` string.
  // Examples: "USD 250.000", "AED 1,250,000" → keep ints only.
  let priceCents: number | null = null;
  if (typeof meta.priceCents === 'number' && Number.isFinite(meta.priceCents)) {
    priceCents = Math.round(meta.priceCents);
  } else if (typeof meta.price === 'string') {
    const digits = meta.price.replace(/[^\d]/g, '');
    if (digits.length > 0) priceCents = Number.parseInt(digits, 10);
  }
  const beds = typeof meta.beds === 'number' ? meta.beds : null;
  const baths = typeof meta.baths === 'number' ? meta.baths : null;
  const m2 =
    typeof meta.sqm === 'number'
      ? meta.sqm
      : typeof meta.m2 === 'number'
        ? (meta.m2 as number)
        : null;
  const place = {
    addressPublicPart:
      (meta.addressPublicPart as string | undefined) ??
      (meta.city as string | undefined) ??
      null,
    neighborhood: (meta.neighborhood as string | undefined) ?? null,
    propertyType: (meta.propertyType as Listing['propertyType']) ?? null,
  };
  const publicName = Object.values(place).some(Boolean)
    ? publicListingTitle(place, options?.locale)
    : null;
  const seed: Partial<Listing> & { title?: string | null } = {
    // Imported inventory is meant to go live for the WhatsApp AI immediately.
    // Agents can still switch to draft in the form before submit.
    //
    // At the workspace's active-listing cap, seed `draft` instead: an import
    // the agent already paid a scrape for must not be thrown away at submit
    // time by the cap bounce. The page surfaces the cap notice alongside it.
    status: options?.atListingCap ? 'draft' : 'active',
    // The form's required "title" input seeds from this; address fields are
    // separate. The scraper puts the listing headline here (e.g. Zonaprop's
    // ld+json `name`). Without one, name it by what buyers may see: the full
    // address is private and the title ends up in the public link.
    // Cut to the 200 characters the form accepts.
    title:
      ((meta.title as string | undefined)?.trim() || publicName)?.slice(0, 200) ??
      null,
    addressFull: address ?? '',
    addressPublicPart: place.addressPublicPart,
    priceCents,
    // Fall back to the market's default currency (ARS for AR, AED for UAE, …),
    // not a blanket USD — an Argentine import with no explicit currency should
    // seed ARS so the agent isn't shown a USD price they have to correct.
    // Pasted text was already read with the market in mind: a price it could not
    // put a currency on stays without one, and the form asks. The same goes for
    // a price from a page whose market is unknown: the workspace's is a guess.
    currency:
      (meta.currency as string | undefined)?.toUpperCase() ??
      (priceCents !== null && (p.source === 'paste_text' || !marketCode)
        ? undefined
        : getMarketProfile(marketCode ?? options?.workspaceMarket ?? null)
            .defaultCurrency),
    beds,
    baths,
    m2,
    m2Covered: typeof meta.sqmCovered === 'number' ? meta.sqmCovered : typeof meta.m2Covered === 'number' ? meta.m2Covered : null,
    propertyType: place.propertyType,
    operationType: (meta.operationType as Listing['operationType']) ?? null,
    neighborhood: place.neighborhood,
    parkingSpots: typeof meta.parkingSpots === 'number' ? meta.parkingSpots : null,
    floor: (meta.floor as string | undefined) ?? null,
    age: (meta.age as string | undefined) ?? null,
    orientation: (meta.orientation as string | undefined) ?? null,
    disposition: (meta.disposition as string | undefined) ?? null,
    amenities: Array.isArray(meta.amenities) ? meta.amenities as string[] : [],
    descriptionLong: (meta.descriptionLong as string | undefined) ?? null,
    market: (meta.market as Listing['market']) ?? null,
    fees: Array.isArray(meta.fees) ? meta.fees as Listing['fees'] : [],
    // Map pin from the import (scraped geo block or worker-geocoded address).
    // Only carry a valid pair so the form's location picker opens on it.
    lat: typeof meta.lat === 'number' && Number.isFinite(meta.lat) ? meta.lat : null,
    lng: typeof meta.lng === 'number' && Number.isFinite(meta.lng) ? meta.lng : null,
  };
  return seed;
}

import type { ScrapedListing } from './types';

/** Sources that belong to the AR market. */
const AR_SOURCES = new Set(['zonaprop', 'argenprop', 'mercadolibre']);
/** Sources that belong to the UAE market. */
const UAE_SOURCES = new Set(['bayut', 'propertyfinder', 'dubizzle']);
/** Sources that belong to the MX market. */
const MX_SOURCES = new Set(['inmuebles24']);
/** Sources that belong to the ES market. */
const ES_SOURCES = new Set(['idealista']);
/** Sources that belong to the UK market. */
const UK_SOURCES = new Set(['rightmove']);
/** Sources that belong to the BR market. */
const BR_SOURCES = new Set(['vivareal', 'zapimoveis', 'imovelweb', 'olximoveis']);

/**
 * Resolve the market code from the scraper source string.
 *
 * `US` is the fallback, not a portal: no US source is registered. A registered
 * source reaching `US` means somebody added a scraper without adding it here,
 * which silently ships ft2 + USD to that market. to-import-payload.test.ts
 * fails the build on exactly that.
 */
export type ImportMarket = 'AR' | 'BR' | 'UAE' | 'US' | 'MX' | 'ES' | 'UK';

function hostnameOf(sourceUrl: string | undefined): string {
  if (!sourceUrl) return '';
  try {
    return new URL(sourceUrl).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * Bayut hosts listings in UAE, Egypt, and KSA. The DB market_code enum has
 * UAE only — do not stamp EG/SA rows as UAE (wrong sqft/AED). Return null so
 * the import omits market and the agent/form can set it.
 */
export function bayutMarketFromUrl(sourceUrl: string | undefined): ImportMarket | null {
  const host = hostnameOf(sourceUrl);
  if (host === 'bayut.com.eg' || host.endsWith('.bayut.com.eg')) return null;
  if (host === 'bayut.sa' || host.endsWith('.bayut.sa')) return null;
  return 'UAE';
}

/** Properati also runs in countries that have no market here: leave those open. */
function properatiMarketFromUrl(sourceUrl: string | undefined): ImportMarket | null {
  return /(?:^|\.)properati\.com\.(?:co|pe|ec|uy|pa)$/.test(hostnameOf(sourceUrl)) ? null : 'AR';
}

export function sourceToMarket(
  source: string,
  sourceUrl?: string,
): ImportMarket | null {
  if (source === 'properati') return properatiMarketFromUrl(sourceUrl);
  if (AR_SOURCES.has(source)) return 'AR';
  if (BR_SOURCES.has(source)) return 'BR';
  if (source === 'bayut') return bayutMarketFromUrl(sourceUrl);
  if (UAE_SOURCES.has(source)) return 'UAE';
  if (MX_SOURCES.has(source)) return 'MX';
  if (ES_SOURCES.has(source)) return 'ES';
  if (UK_SOURCES.has(source)) return 'UK';
  // The universal JSON-LD scraper reads any site in any country: leave the
  // market open so the form uses the agent's own instead of stamping US/ft².
  if (source === 'generic') return null;
  return 'US';
}

/**
 * Map a ScrapedListing into the `listingMeta` + `photos` shape persisted on a
 * listing_imports row (structurally a `ListingImportPayload` minus `source` /
 * `photoStatus`, which the caller adds). Kept here, framework-free, so both the
 * web import path and the worker scrape job share one mapping.
 *
 * `photos` are source URLs (not R2 keys); the photo-download job uploads them
 * to R2 separately.
 */
export function scrapedToImportMeta(
  scraped: ScrapedListing,
  sourceUrl?: string,
): {
  listingMeta: Record<string, unknown>;
  photos: string[];
} {
  const market = sourceToMarket(scraped.source, sourceUrl);

  // Prefer generic fees from the scraper; fall back to legacy expensasCents → ARS
  const fees: Array<{
    key: string;
    amountCents: number;
    currency: string;
    cadence: 'monthly' | 'annual';
  }> = scraped.fees && scraped.fees.length > 0
    ? scraped.fees
    : (scraped.expensasCents != null && scraped.expensasCents > 0
        ? [{ key: 'expensas', amountCents: scraped.expensasCents, currency: 'ARS', cadence: 'monthly' as const }]
        : []);

  return {
    listingMeta: {
      title: scraped.title,
      address: scraped.address,
      addressPublicPart: scraped.addressPublicPart,
      neighborhood: scraped.neighborhood,
      propertyType: scraped.propertyType,
      operationType: scraped.operationType,
      priceCents: scraped.priceCents,
      currency: scraped.currency,
      ...(market ? { market } : {}),
      fees,
      beds: scraped.beds,
      baths: scraped.baths,
      sqm: scraped.m2,
      sqmCovered: scraped.m2Covered,
      parkingSpots: scraped.parkingSpots,
      floor: scraped.floor,
      age: scraped.age,
      orientation: scraped.orientation,
      disposition: scraped.disposition,
      amenities: scraped.amenities,
      descriptionLong: scraped.descriptionLong,
      // Map pin, when the scraper extracted one directly. Only carried as a
      // pair; the worker geocodes the address when these are absent.
      lat: scraped.lat,
      lng: scraped.lng,
    },
    photos: scraped.photos,
  };
}

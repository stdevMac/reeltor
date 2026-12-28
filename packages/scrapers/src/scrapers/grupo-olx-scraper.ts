import type { ListingScraper, NormalizedListing, ScrapedListing } from './types';
import { normalizeListing } from './normalize-listing';
import { pinPhotoHosts, PHOTO_CDN_DOMAINS } from './pin-photo-host';
import { fetchUnlockedHtml } from './web-unlocker';
import { usableListingOrThrow } from './challenge';
import { extractNextData, findNodeByShape, firstPositive, str } from './next-data';
import { parseBrlAmountCents } from './br-format';
import { urlHostInAllowlist } from './host-allowlist';

/**
 * VivaReal and ZAP Imoveis, the two Grupo OLX portals.
 *
 * One engine, two registry entries: both sites are the same Next.js app and
 * embed the same listing object (`pricingInfos` + `address`) in __NEXT_DATA__.
 * Registering the class twice with a different `source` keeps the market
 * mapping, the CDN pinning and the posture table per-brand while the parser
 * stays single.
 */
export type GrupoOlxSource = 'vivareal' | 'zapimoveis';

const HOSTS: Record<GrupoOlxSource, readonly string[]> = {
  vivareal: ['vivareal.com', 'vivareal.com.br'],
  zapimoveis: ['zapimoveis.com.br'],
};

/** Grupo OLX `unitTypes` to our property taxonomy. */
const UNIT_TYPES: Record<string, ScrapedListing['propertyType']> = {
  APARTMENT: 'apartment',
  PENTHOUSE: 'apartment',
  FLAT: 'apartment',
  KITNET: 'apartment',
  CONDOMINIUM: 'house',
  HOME: 'house',
  FARM: 'house',
  ALLOTMENT_LAND: 'land',
  RESIDENTIAL_ALLOTMENT_LAND: 'land',
  BUILDING: 'office',
  OFFICE: 'office',
  BUSINESS: 'commercial',
  COMMERCIAL_PROPERTY: 'commercial',
  SHED_DEPOSIT_WAREHOUSE: 'warehouse',
};

const RENTAL_PERIODS: Record<string, ScrapedListing['pricePeriod']> = {
  DAILY: 'day',
  WEEKLY: 'week',
  MONTHLY: 'month',
  YEARLY: 'year',
};

/**
 * Gallery URLs come back at thumbnail size (`/crop/342x256/`) and sometimes as
 * templates (`{action}`, `{width}x{height}`). Normalize both to one large
 * variant so the video pipeline gets usable pixels.
 */
function upsize(url: string): string {
  return url
    .replace(/\{action\}/gi, 'fit-in')
    .replace(/\{width\}x\{height\}/gi, '1200x900')
    .replace(/\/(?:crop|fit-in)\/\d+x\d+\//i, '/fit-in/1200x900/');
}

function joinAddress(addr: Record<string, unknown> | undefined): {
  address: string;
  neighborhood?: string;
} {
  if (!addr) return { address: 'Unknown address' };
  const street = str(addr.street);
  const number = str(addr.streetNumber);
  const line1 = street ? [street, number].filter(Boolean).join(' ') : undefined;
  const neighborhood = str(addr.neighborhood);
  const parts = [line1, neighborhood, str(addr.city), str(addr.state)].filter(
    (p): p is string => !!p,
  );
  return {
    address: parts.length > 0 ? parts.join(', ') : 'Unknown address',
    neighborhood,
  };
}

export class GrupoOlxScraper implements ListingScraper {
  readonly source: GrupoOlxSource;

  constructor(source: GrupoOlxSource) {
    this.source = source;
  }

  canHandle(url: string): boolean {
    return urlHostInAllowlist(url, HOSTS[this.source]);
  }

  static parseHtml(html: string, source: GrupoOlxSource): NormalizedListing {
    const empty: ScrapedListing = { source, address: 'Unknown address', photos: [] };
    const data = extractNextData(html);
    if (!data) return normalizeListing(empty);

    const node = findNodeByShape(
      data,
      (o) => Array.isArray(o.pricingInfos) && (o.pricingInfos as unknown[]).length > 0,
    );
    if (!node) return normalizeListing(empty);

    const pricing = (node.pricingInfos as Array<Record<string, unknown>>)[0] ?? {};
    const business = String(pricing.businessType ?? '').toUpperCase();
    const operationType: ScrapedListing['operationType'] =
      business === 'SALE' ? 'sale' : business === 'RENTAL' ? 'rent' : undefined;

    const priceCents = parseBrlAmountCents(
      pricing.price as string | number | undefined,
    );

    // `rentalInfo.period` is MONTHLY, or DAILY / YEARLY for the odd ad.
    const rental = pricing.rentalInfo as Record<string, unknown> | undefined;
    const period = String(rental?.period ?? '').toUpperCase();
    const pricePeriod = RENTAL_PERIODS[period];

    const fees: NonNullable<ScrapedListing['fees']> = [];
    const condo = parseBrlAmountCents(pricing.monthlyCondoFee as string | number | undefined);
    if (condo != null) {
      fees.push({ key: 'condominio', amountCents: condo, currency: 'BRL', cadence: 'monthly' });
    }
    const iptu = parseBrlAmountCents(pricing.yearlyIptu as string | number | undefined);
    if (iptu != null) {
      fees.push({ key: 'iptu', amountCents: iptu, currency: 'BRL', cadence: 'annual' });
    }

    const addrNode = (node.address ?? undefined) as Record<string, unknown> | undefined;
    const { address, neighborhood } = joinAddress(addrNode);
    const point = addrNode?.point as Record<string, unknown> | undefined;
    const lat = typeof point?.lat === 'number' ? point.lat : undefined;
    const lng = typeof point?.lon === 'number' ? point.lon : undefined;
    const hasGeo =
      lat != null && lng != null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

    const unitType = Array.isArray(node.unitTypes)
      ? String((node.unitTypes as unknown[])[0] ?? '').toUpperCase()
      : '';

    const rawPhotos = (Array.isArray(node.images) ? node.images : [])
      .map((i) => (typeof i === 'string' ? i : str((i as Record<string, unknown>)?.url)))
      .filter((u): u is string => !!u)
      .map(upsize);

    return normalizeListing({
      source,
      title: str(node.title),
      address,
      neighborhood,
      propertyType: UNIT_TYPES[unitType],
      operationType,
      priceCents,
      currency: priceCents != null ? 'BRL' : undefined,
      pricePeriod,
      fees: fees.length > 0 ? fees : undefined,
      beds: firstPositive(node.bedrooms),
      baths: firstPositive(node.bathrooms),
      parkingSpots: firstPositive(node.parkingSpaces),
      m2: firstPositive(node.totalAreas) ?? firstPositive(node.usableAreas),
      m2Covered: firstPositive(node.usableAreas),
      amenities: Array.isArray(node.amenities)
        ? (node.amenities as unknown[]).map((a) => str(a)).filter((a): a is string => !!a)
        : undefined,
      descriptionLong: str(node.description),
      lat: hasGeo ? lat : undefined,
      lng: hasGeo ? lng : undefined,
      photos: pinPhotoHosts(rawPhotos, PHOTO_CDN_DOMAINS[source]),
    });
  }

  async scrape(url: string): Promise<NormalizedListing> {
    const html = await fetchUnlockedHtml(url, {
      country: 'BR',
      languages: ['pt-BR', 'pt'],
    });
    return usableListingOrThrow(
      html,
      (h) => GrupoOlxScraper.parseHtml(h, this.source),
      this.source,
    );
  }
}

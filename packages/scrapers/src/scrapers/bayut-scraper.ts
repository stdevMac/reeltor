import type { ListingScraper, NormalizedListing } from './types';
import { normalizeListing } from './normalize-listing';
import { inferOperationType } from './operation-type';
import { readPortalPrice } from './pasted-amounts';
import { sqftToM2 } from '@reeltor/listings/markets';
import { usableListingOrThrow } from './challenge';
import { fetchUnlockedHtml, type UnlockOpts } from './web-unlocker';
import { urlHostInAllowlist } from './host-allowlist';

/** Known Bayut registrable domains (UAE + regional TLDs we have shipped against). */
const BAYUT_HOSTS = ['bayut.com', 'bayut.sa', 'bayut.com.eg'] as const;

function strip(s: string | undefined): string | undefined {
  return s ? s.replace(/\s+/g, ' ').trim() : undefined;
}

function asNumber(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const n = Number(s.replace(/[^\d]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

const HEADER_RE = /aria-label="Property header"[^<>]{0,500}>([^<]+)/i;
const TITLE_FALLBACK = /<title>([^<]+)<\/title>/i;
const PRICE_RE = /aria-label="Price"[^<>]{0,500}>([^<]+)/i;
const CURRENCY_RE = /aria-label="Currency"[^<>]{0,500}>([^<]+)/i;
const FREQUENCY_RE = /aria-label="Frequency"[^<>]{0,500}>([^<]+)/i;
const BEDS_RE = /aria-label="Beds"[^<>]{0,500}>(\d+)/i;
const BATHS_RE = /aria-label="Baths"[^<>]{0,500}>(\d+)/i;
const AREA_RE = /aria-label="Area"[^<>]{0,500}>([\d,]+)\s*(sqft|sqm|sq\.\s*ft|sq\.\s*m)?/i;
const PHOTO_RE_PRIMARY = /src="(https:\/\/images\.bayut\.com[^"]+)"/g;
const PHOTO_RE_DATA = /data-src="(https:\/\/images\.bayut\.com[^"]+)"/g;

export class BayutScraper implements ListingScraper {
  readonly source = 'bayut';

  canHandle(url: string): boolean {
    return urlHostInAllowlist(url, BAYUT_HOSTS);
  }

  static parseHtml(html: string): NormalizedListing {
    const address =
      strip(html.match(HEADER_RE)?.[1]) ??
      strip(html.match(TITLE_FALLBACK)?.[1]) ??
      'Unknown address';

    const { priceCents, currency, pricePeriod } = readPortalPrice(
      [CURRENCY_RE, PRICE_RE, FREQUENCY_RE].map((re) => html.match(re)?.[1] ?? '').join(' '),
    );

    const beds = asNumber(html.match(BEDS_RE)?.[1]);
    const baths = asNumber(html.match(BATHS_RE)?.[1]);

    const areaMatch = html.match(AREA_RE);
    const areaRaw = areaMatch?.[1];
    const areaUnit = areaMatch?.[2]?.toLowerCase().replace(/\s|\./g, '') ?? '';
    const isSqm = areaUnit === 'sqm';
    const areaVal = areaRaw ? asNumber(areaRaw) : undefined;
    const m2 =
      areaVal === undefined
        ? undefined
        : isSqm
          ? areaVal
          : sqftToM2(areaVal);

    const opText = `${address} ${strip(html.match(TITLE_FALLBACK)?.[1]) ?? ''}`;
    const operationType = inferOperationType(opText);

    const photoUrls = new Set<string>();
    for (const m of html.matchAll(PHOTO_RE_PRIMARY)) photoUrls.add(m[1]!);
    for (const m of html.matchAll(PHOTO_RE_DATA)) photoUrls.add(m[1]!);

    return normalizeListing({
      source: 'bayut',
      address,
      priceCents,
      currency,
      // Rents are yearly here unless the page says otherwise.
      pricePeriod: pricePeriod ?? (operationType === 'rent' ? 'year' : undefined),
      beds,
      baths,
      m2,
      operationType,
      photos: Array.from(photoUrls),
    });
  }

  async scrape(
    url: string,
    resolveHostOrOpts?:
      | ((host: string) => Promise<string[]>)
      | Partial<UnlockOpts>,
  ): Promise<NormalizedListing> {
    const extraOpts: Partial<UnlockOpts> =
      typeof resolveHostOrOpts === 'function'
        ? { resolveHost: resolveHostOrOpts }
        : (resolveHostOrOpts ?? {});
    const html = await fetchUnlockedHtml(url, {
      country: 'AE',
      languages: ['en-AE', 'en'],
      ...extraOpts,
    });
    return usableListingOrThrow(html, BayutScraper.parseHtml, 'bayut');
  }
}

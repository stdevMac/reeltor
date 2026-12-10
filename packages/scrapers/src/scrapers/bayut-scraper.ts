import type { ListingScraper, ScrapedListing } from './types';
import { M2_TO_SQFT } from '@reeltor/listings/markets';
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

const HEADER_RE = /aria-label="Property header"[^>]*>([^<]+)/i;
const TITLE_FALLBACK = /<title>([^<]+)<\/title>/i;
const PRICE_RE = /aria-label="Price"[^>]*>([^<]+)/i;
const BEDS_RE = /aria-label="Beds"[^>]*>(\d+)/i;
const BATHS_RE = /aria-label="Baths"[^>]*>(\d+)/i;
const AREA_RE = /aria-label="Area"[^>]*>([\d,]+)\s*(sqft|sqm|sq\.\s*ft|sq\.\s*m)?/i;
const PHOTO_RE_PRIMARY = /src="(https:\/\/images\.bayut\.com[^"]+)"/g;
const PHOTO_RE_DATA = /data-src="(https:\/\/images\.bayut\.com[^"]+)"/g;

function parsePriceParts(raw: string): { priceCents?: number; currency?: string } {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  let currency: string | undefined;
  if (/AED/i.test(cleaned)) currency = 'AED';
  else if (/USD|US\$/i.test(cleaned)) currency = 'USD';

  const numStr = cleaned.replace(/[^\d.,]/g, '').replace(/,/g, '');
  const num = Number(numStr);
  const priceCents = Number.isFinite(num) && num > 0 ? Math.round(num * 100) : undefined;
  return { priceCents, currency };
}

export class BayutScraper implements ListingScraper {
  readonly source = 'bayut';

  canHandle(url: string): boolean {
    return urlHostInAllowlist(url, BAYUT_HOSTS);
  }

  static parseHtml(html: string): ScrapedListing {
    const address =
      strip(html.match(HEADER_RE)?.[1]) ??
      strip(html.match(TITLE_FALLBACK)?.[1]) ??
      'Unknown address';

    const priceRaw = strip(html.match(PRICE_RE)?.[1]);
    const { priceCents, currency } = priceRaw
      ? parsePriceParts(priceRaw)
      : { priceCents: undefined, currency: undefined };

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
          : Math.round(areaVal / M2_TO_SQFT);

    const opText = `${address} ${strip(html.match(TITLE_FALLBACK)?.[1]) ?? ''}`;
    const operationType: ScrapedListing['operationType'] = /for\s+rent|to\s+rent|rental/i.test(opText)
      ? 'rent'
      : /for\s+sale/i.test(opText)
        ? 'sale'
        : undefined;

    const photoUrls = new Set<string>();
    for (const m of html.matchAll(PHOTO_RE_PRIMARY)) photoUrls.add(m[1]!);
    for (const m of html.matchAll(PHOTO_RE_DATA)) photoUrls.add(m[1]!);

    return {
      source: 'bayut',
      address,
      priceCents,
      currency,
      beds,
      baths,
      m2,
      operationType,
      photos: Array.from(photoUrls),
    };
  }

  async scrape(
    url: string,
    resolveHostOrOpts?:
      | ((host: string) => Promise<string[]>)
      | Partial<UnlockOpts>,
  ): Promise<ScrapedListing> {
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

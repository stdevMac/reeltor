import type { ListingScraper, NormalizedListing } from './types';
import { normalizeListing } from './normalize-listing';
import { firstAreaM2 } from './area';
import { readPortalPrice } from './pasted-amounts';
import { pinPhotoHosts, PHOTO_CDN_DOMAINS } from './pin-photo-host';
import { fetchUnlockedHtml } from './web-unlocker';
import { usableListingOrThrow } from './challenge';
import { urlHostInAllowlist } from './host-allowlist';

/** Properati multi-country registrable domains we ship against. */
const PROPERATI_HOSTS = [
  'properati.com',
  'properati.com.ar',
  'properati.com.co',
  'properati.com.pe',
  'properati.com.ec',
  'properati.com.uy',
  'properati.com.pa',
] as const;

/** What a bare "$" means on the country sites; everywhere else it is ARS. */
const DOLLAR_SIGN: Record<string, string> = {
  'properati.com.co': 'COP',
  'properati.com.pe': 'USD',
  'properati.com.ec': 'USD',
  'properati.com.uy': 'UYU',
  'properati.com.pa': 'USD',
};

function dollarSignCurrency(url: string | undefined): string {
  const country = Object.keys(DOLLAR_SIGN).find((d) => url && urlHostInAllowlist(url, [d]));
  return country ? DOLLAR_SIGN[country]! : 'ARS';
}

function strip(s: string | undefined): string | undefined {
  if (!s) return undefined;
  return s.replace(/\s+/g, ' ').trim();
}

function asNumber(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const n = Number(s.replace(/[^\d]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

// Properati detail pages are SPAs that load listing data via XHR.
// Server-rendered HTML carries only meta/OG tags and a description.
// We parse whatever structured data is in the initial HTML and rely
// on og:tags for core fields.
const OG_TITLE_RE = /property="og:title"\s+content="([^"]+)"/i;
const OG_DESC_RE = /property="og:description"\s+content="([^"]+)"/i;
const OG_IMAGE_RE = /property="og:image"\s+content="([^"]+)"/i;
const META_DESC_RE = /name="description"\s+content="([^"]+)"/i;

// Detail blocks rendered by Firecrawl/SPA
const BEDS_RE = /data-test="bedrooms-value"[^>]*>(\d+)/i;
const BATHS_RE = /data-test="full-bathrooms-value"[^>]*>(\d+)/i;
const AREA_RE = /data-test="floor-area-value"[^>]*>\s*(\d[\d.,]*)/i;
const PRICE_RE = /data-test="listing-price"[^>]*>([^<]+)/i;

export class ProperatiScraper implements ListingScraper {
  readonly source = 'properati';

  canHandle(url: string): boolean {
    // Exact multi-country allowlist (H3a) — no open TLD wildcards.
    return urlHostInAllowlist(url, PROPERATI_HOSTS);
  }

  static parseHtml(html: string, url?: string): NormalizedListing {
    const title = strip(html.match(OG_TITLE_RE)?.[1]);
    const descriptionRaw = strip(html.match(META_DESC_RE)?.[1]) ?? strip(html.match(OG_DESC_RE)?.[1]);
    const desc = strip(descriptionRaw);

    // Extract structured fields from SPA-rendered data-test attributes
    const beds = asNumber(html.match(BEDS_RE)?.[1]);
    const baths = asNumber(html.match(BATHS_RE)?.[1]);
    const m2 = firstAreaM2(html.match(AREA_RE)?.[1]);

    // Price from the rendered listing price block
    const { priceCents, currency, pricePeriod } = readPortalPrice(
      html.match(PRICE_RE)?.[1],
      dollarSignCurrency(url),
    );

    // Address from OG title (e.g. "Apartamento en alquiler en Ostende")
    const addressParts = title?.split(/,? en /i) ?? [];
    const neighborhood = addressParts.length >= 2 ? addressParts[addressParts.length - 1] : undefined;

    // Photos
    const ogImage = html.match(OG_IMAGE_RE)?.[1];
    const photoUrls = ogImage ? [ogImage] : [];
    const photos = pinPhotoHosts(photoUrls, PHOTO_CDN_DOMAINS.properati);

    return normalizeListing({
      source: 'properati',
      address: title ?? 'Unknown address',
      neighborhood,
      priceCents,
      currency,
      pricePeriod,
      beds,
      baths,
      m2,
      descriptionLong: desc,
      photos,
    });
  }

  async scrape(url: string): Promise<NormalizedListing> {
    const html = await fetchUnlockedHtml(url, {
      country: 'AR',
      languages: ['es-AR', 'es'],
    });
    return usableListingOrThrow(html, (page) => ProperatiScraper.parseHtml(page, url), 'properati');
  }
}

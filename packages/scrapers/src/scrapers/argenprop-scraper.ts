import type { ListingScraper, ScrapedListing } from './types';
import { pinPhotoHosts, PHOTO_CDN_DOMAINS } from './pin-photo-host';
import { fetchUnlockedHtml } from './web-unlocker';
import { usableListingOrThrow } from './challenge';
import { urlHostInAllowlist } from './host-allowlist';

const ARGENPROP_HOSTS = ['argenprop.com', 'argenprop.com.ar'] as const;

function strip(s: string | undefined): string | undefined {
  if (!s) return undefined;
  return s.replace(/\s+/g, ' ').trim();
}

function asNumber(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const n = Number(s.replace(/[^\d]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

// Decimal-aware parse for AR area values ("40,5 m²"): Spanish notation uses '.'
// for thousands and ',' for the decimal. asNumber strips non-digits and would
// turn "40,5" into 405; this drops thousands dots, treats ',' as the decimal
// point, then rounds. Use ONLY for area — beds/baths/ambientes are integers.
function asDecimal(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const cleaned = s.replace(/[^\d.,]/g, '');
  if (!cleaned) return undefined;
  const n = Number(cleaned.replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
}

function parsePriceParts(raw: string): { priceCents?: number; currency?: string } {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  let currency: string | undefined;
  if (/USD|U\$S/i.test(cleaned)) currency = 'USD';
  else if (/ARS|\$/i.test(cleaned)) currency = 'ARS';

  const numStr = cleaned.replace(/[^\d.,]/g, '');
  const normalized = numStr.replace(/\./g, '').replace(',', '.');
  const num = Number(normalized);
  const priceCents = Number.isFinite(num) && num > 0 ? Math.round(num * 100) : undefined;
  return { priceCents, currency };
}

function parseExpensasCents(raw: string): number | undefined {
  const match = raw.match(/\$\s*([\d.]+)/);
  if (!match?.[1]) return undefined;
  const normalized = match[1].replace(/\./g, '');
  const num = Number(normalized);
  return Number.isFinite(num) && num > 0 ? Math.round(num * 100) : undefined;
}

// Photo extraction: Argenprop photos live as `background: url(...)` inline
// styles on gallery divs, `og:image` meta, and `<link rel="preload" as="image">`.
const PHOTO_URL_BG_RE = /url\((https:\/\/www\.argenprop\.com\/static-content\/[^)]+\.(?:jpg|jpeg|png|webp)[^)]*)\)/gi;
const PHOTO_URL_OG_RE = /property="og:image"\s+content="([^"]+)"/i;
const PHOTO_URL_PRELOAD_RE = /<link[^>]+rel="preload"[^>]+as="image"[^>]+href="([^"]+)"/gi;

// Feature list sections: "Características", "Datos básicos", "Superficie"
const FEATURE_ITEM_RE = /<h3>\s*([^:]+):\s*<strong[^>]*>([^<]+)<\/strong>\s*<\/h3>/gi;

export class ArgenpropScraper implements ListingScraper {
  readonly source = 'argenprop';

  canHandle(url: string): boolean {
    return urlHostInAllowlist(url, ARGENPROP_HOSTS);
  }

  static parseHtml(html: string): ScrapedListing {
    const fromJson = ArgenpropScraper.parseFromJson(html);
    const listing = fromJson ?? ArgenpropScraper.parseFromDom(html);
    listing.photos = pinPhotoHosts(listing.photos, PHOTO_CDN_DOMAINS.argenprop);
    return listing;
  }

  private static parseFromJson(html: string): ScrapedListing | null {
    let realty: Record<string, unknown> | null = null;
    for (const m of html.matchAll(
      /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g,
    )) {
      try {
        const j = JSON.parse(m[1]!.trim()) as Record<string, unknown>;
        const t = String(j['@type'] ?? '');
        if (t === 'Apartment' || t === 'House' || t === 'SingleFamilyResidence') {
          realty = j;
          break;
        }
      } catch {
        // skip non-JSON / malformed blocks
      }
    }
    if (!realty) return null;

    const addr = (realty.address as Record<string, unknown> | undefined) ?? {};
    const num = (v: unknown): number | undefined =>
      typeof v === 'number' && Number.isFinite(v) ? v : undefined;
    const floorSize = realty.floorSize as { value?: unknown } | undefined;

    // Extract price and expensas from the DOM (not in JSON-LD)
    const { priceCents, currency } = ArgenpropScraper.extractPrice(html);
    const expensasCents = ArgenpropScraper.extractExpensas(html);

    // Extract bathrooms from features section (not in JSON-LD)
    const baths = ArgenpropScraper.extractFeatureNumber(html, /baños/i);
    const rooms = num(realty.numberOfRooms);

    const photos = ArgenpropScraper.extractPhotos(html);

    // Expensas (building maintenance) are ALWAYS billed in ARS in Argentina,
    // even when the sale/rent price is quoted in USD — never inherit the price
    // currency here or a USD listing would mislabel a 125k ARS fee as USD.
    const fees = expensasCents
      ? [{ key: 'expensas', amountCents: expensasCents, currency: 'ARS', cadence: 'monthly' as const }]
      : undefined;

    return {
      source: 'argenprop',
      title: strip(realty.name as string | undefined),
      address: strip(addr.streetAddress as string | undefined) ?? strip(realty.name as string | undefined),
      neighborhood: strip(addr.addressRegion as string | undefined),
      propertyType: String(realty['@type'] ?? '') === 'House' ? 'house' : 'apartment',
      operationType: /alquiler/i.test(String(realty.name ?? '')) ? 'rent' : undefined,
      priceCents,
      currency,
      beds: num(realty.numberOfBedrooms),
      baths,
      m2: num(floorSize?.value),
      disposition: rooms ? `${rooms} ambientes` : undefined,
      descriptionLong: strip(realty.description as string | undefined),
      fees,
      expensasCents,
      photos,
    };
  }

  private static parseFromDom(html: string): ScrapedListing {
    const { priceCents, currency } = ArgenpropScraper.extractPrice(html);
    const expensasCents = ArgenpropScraper.extractExpensas(html);
    const beds = ArgenpropScraper.extractFeatureNumber(html, /dormitorios/i);
    const baths = ArgenpropScraper.extractFeatureNumber(html, /baños/i);
    const m2 = ArgenpropScraper.extractFeatureDecimal(html, /(?:sup\.\s*cubierta|sup\.\s*total)/i);
    const photos = ArgenpropScraper.extractPhotos(html);

    // Expensas (building maintenance) are ALWAYS billed in ARS in Argentina,
    // even when the sale/rent price is quoted in USD — never inherit the price
    // currency here or a USD listing would mislabel a 125k ARS fee as USD.
    const fees = expensasCents
      ? [{ key: 'expensas', amountCents: expensasCents, currency: 'ARS', cadence: 'monthly' as const }]
      : undefined;

    return {
      source: 'argenprop',
      address: 'Unknown address',
      priceCents,
      currency,
      beds,
      baths,
      m2,
      expensasCents,
      fees,
      photos,
    };
  }

  private static extractPrice(html: string): { priceCents?: number; currency?: string } {
    const m = html.match(/class="titlebar__price"[^>]*>([\s\S]*?)<\/p>/i);
    if (m?.[1]) return parsePriceParts(m[1]);
    return {};
  }

  private static extractExpensas(html: string): number | undefined {
    const m = html.match(/class="titlebar__expenses[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
    if (m?.[1]) return parseExpensasCents(m[1]);
    return undefined;
  }

  private static extractFeatureNumber(html: string, labelRe: RegExp): number | undefined {
    for (const m of html.matchAll(FEATURE_ITEM_RE)) {
      const label = m[1]!;
      const value = m[2]!;
      if (labelRe.test(label)) {
        return asNumber(value);
      }
    }
    return undefined;
  }

  // Like extractFeatureNumber but decimal-aware (for area: "40,5 m²" → 41).
  private static extractFeatureDecimal(html: string, labelRe: RegExp): number | undefined {
    for (const m of html.matchAll(FEATURE_ITEM_RE)) {
      const label = m[1]!;
      const value = m[2]!;
      if (labelRe.test(label)) {
        return asDecimal(value);
      }
    }
    return undefined;
  }

  private static extractPhotos(html: string): string[] {
    const urls = new Set<string>();
    // Background URLs on gallery divs
    for (const m of html.matchAll(PHOTO_URL_BG_RE)) {
      urls.add(m[1]!);
    }
    // og:image meta
    const og = html.match(PHOTO_URL_OG_RE);
    if (og?.[1]) urls.add(og[1]!);
    // Preload link tags
    for (const m of html.matchAll(PHOTO_URL_PRELOAD_RE)) {
      urls.add(m[1]!);
    }
    // Keep only real listing photos: Argenprop serves these under
    // /static-content/. og:image and preload also point at the site logo / UI
    // assets (e.g. /Content/images/argenprop-logo.webp) which must never become
    // listing photos (they'd land in the gallery and the generated video).
    return Array.from(urls).filter((u) => /\/static-content\//i.test(u));
  }

  async scrape(url: string): Promise<ScrapedListing> {
    const html = await fetchUnlockedHtml(url, {
      country: 'AR',
      languages: ['es-AR', 'es'],
    });
    return usableListingOrThrow(html, ArgenpropScraper.parseHtml, 'argenprop');
  }
}

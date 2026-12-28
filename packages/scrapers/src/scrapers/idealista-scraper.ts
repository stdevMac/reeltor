import type { ListingScraper, NormalizedListing, ScrapedListing } from './types';
import { blockAfter, jsonLdBlocks, tagAttributes, withoutTags } from './html';
import { normalizeListing } from './normalize-listing';
import { firstAreaM2 } from './area';
import { inferOperationType } from './operation-type';
import { readPortalPrice } from './pasted-amounts';
import { pinPhotoHosts, PHOTO_CDN_DOMAINS } from './pin-photo-host';
import { fetchUnlockedHtml } from './web-unlocker';
import { usableListingOrThrow } from './challenge';
import { urlHostInAllowlist } from './host-allowlist';

const IDEALISTA_HOSTS = ['idealista.com'] as const;

function strip(s: string | undefined): string | undefined {
  if (!s) return undefined;
  return s.replace(/\s+/g, ' ').trim();
}

function asNumber(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const n = Number(s.replace(/[^\d]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function parseFeeEuros(raw: string): number | undefined {
  const match = raw.match(/€\s*([\d.,]+)/) ?? raw.match(/(?<![\d.,])([\d.,]+)\s*€/);
  if (!match?.[1]) return undefined;
  const normalized = match[1].replace(/\./g, '').replace(',', '.');
  const num = Number(normalized);
  return Number.isFinite(num) && num > 0 ? Math.round(num * 100) : undefined;
}

function detectPropertyType(
  name?: string,
  type?: string,
): 'apartment' | 'house' | undefined {
  if (type === 'House' || type === 'SingleFamilyResidence') return 'house';
  if (type === 'Apartment') return 'apartment';
  const text = name ?? '';
  if (/chalet|adosado|villa|casa\b|townhouse/i.test(text) && !/\bpiso\b/i.test(text)) return 'house';
  if (/\bpiso\b|apartamento|estudio|ático|ático|bajo\b|dúplex|duplex/i.test(text)) return 'apartment';
  return undefined;
}

// Idealista GALLERY photos live under the /WEB_LISTING/ path on img{N}.idealista.com
// (optionally behind /blur/). Anchoring on that path keeps site chrome / UI
// assets (logos, icons) out of the listing gallery.
const URL_RE = /https?:\/\/[^"'<>\s]{1,1000}/gi;
const GALLERY_PATH = /idealista\..{0,1000}\/WEB_LISTING\//i;
const UP_TO_EXTENSION = /^.*\.(?:jpg|jpeg|png|webp)/i;

// Tealium utag_data — Idealista's main client-side data layer
const UTAG_RE = /var\s+utag_data\s*=\s*(?=\{)/;

export class IdealistaScraper implements ListingScraper {
  readonly source = 'idealista';

  canHandle(url: string): boolean {
    return urlHostInAllowlist(url, IDEALISTA_HOSTS);
  }

  static parseHtml(html: string): NormalizedListing {
    const fromJson = IdealistaScraper.parseFromJson(html);
    const listing = fromJson ?? IdealistaScraper.parseFromDom(html);
    listing.photos = pinPhotoHosts(listing.photos, PHOTO_CDN_DOMAINS.idealista);
    return normalizeListing(listing);
  }

  // ── JSON-LD parser ───────────────────────────────────────────────

  private static parseFromJson(html: string): ScrapedListing | null {
    let realty: Record<string, unknown> | null = null;
    for (const block of jsonLdBlocks(html)) {
      try {
        const j = JSON.parse(block.trim()) as Record<string, unknown>;
        const t = String(j['@type'] ?? '');
        if (
          t === 'Product' ||
          t === 'Apartment' ||
          t === 'House' ||
          t === 'Residence' ||
          t === 'SingleFamilyResidence'
        ) {
          realty = j;
          break;
        }
      } catch {
        // skip malformed blocks
      }
    }
    if (!realty) return null;

    const addr =
      (realty.address as Record<string, unknown> | undefined) ?? {};
    const floorSize =
      realty.floorSize as { value?: unknown; unitCode?: string } | undefined;
    const num = (v: unknown): number | undefined =>
      typeof v === 'number' && Number.isFinite(v) ? v : undefined;

    // offers may be a single object or an array
    let offers: Record<string, unknown> = {};
    const offersRaw = realty.offers;
    if (Array.isArray(offersRaw) && offersRaw.length > 0) {
      offers = (offersRaw[0] as Record<string, unknown>) ?? {};
    } else if (offersRaw && typeof offersRaw === 'object') {
      offers = offersRaw as Record<string, unknown>;
    }

    const price =
      Number(
        String(offers.price ?? (realty as Record<string, unknown>).price ?? ''),
      ) || undefined;
    const priceCents =
      price && Number.isFinite(price) ? Math.round(price * 100) : undefined;
    const currency =
      String(offers.priceCurrency ?? '').toUpperCase() || undefined;

    // Fall back to DOM price when JSON-LD has no price
    const { priceCents: domPrice, currency: domCurr, pricePeriod } =
      IdealistaScraper.extractPrice(html);

    const finalPriceCents = priceCents ?? domPrice;
    const finalCurrency = currency ?? domCurr ?? 'EUR';

    const photos = IdealistaScraper.extractPhotos(html);

    // Fees: comunidad (monthly) + ibi (annual)
    const comunidadCents = IdealistaScraper.extractFeeCents(html, /comunidad/i);
    const ibiCents = IdealistaScraper.extractFeeCents(html, /ibi/i);
    const fees: ScrapedListing['fees'] = [];
    if (comunidadCents)
      fees.push({
        key: 'comunidad',
        amountCents: comunidadCents,
        currency: finalCurrency,
        cadence: 'monthly',
      });
    if (ibiCents)
      fees.push({
        key: 'ibi',
        amountCents: ibiCents,
        currency: finalCurrency,
        cadence: 'annual',
      });

    const address =
      strip(addr.streetAddress as string | undefined) ??
      strip(realty.name as string | undefined);

    const propertyType =
      detectPropertyType(
        strip(realty.name as string | undefined),
        String(realty['@type'] ?? ''),
      ) ?? 'apartment';

    const beds = num(realty.numberOfBedrooms) ?? num(realty.numberOfRooms);
    const baths = num(realty.numberOfBathroomsTotal);

    const m2 = num(floorSize?.value);

    // Geo pin
    const geo = realty.geo as Record<string, unknown> | undefined;
    const lat = num(geo?.latitude);
    const lng = num(geo?.longitude);

    return {
      source: 'idealista',
      title: strip(realty.name as string | undefined),
      address,
      neighborhood: strip(addr.addressLocality as string | undefined),
      propertyType,
      operationType: inferOperationType(strip(realty.name as string | undefined) ?? ''),
      priceCents: finalPriceCents,
      currency: finalCurrency,
      pricePeriod: priceCents == null ? pricePeriod : undefined,
      beds,
      baths,
      m2,
      lat,
      lng,
      descriptionLong: strip(realty.description as string | undefined),
      fees: fees.length > 0 ? fees : undefined,
      photos,
    };
  }

  // ── DOM fallback parser ──────────────────────────────────────────

  private static parseFromDom(html: string): ScrapedListing {
    const { priceCents, currency, pricePeriod } = IdealistaScraper.extractPrice(html);

    // Try utag_data for structured values
    const utag = IdealistaScraper.extractUtagData(html);

    const beds =
      utag.beds ??
      IdealistaScraper.extractFeatureNumber(html, /dormitorios/i);
    const baths =
      utag.baths ??
      IdealistaScraper.extractFeatureNumber(html, /baños|aseos/i);
    const m2 =
      utag.m2 ??
      firstAreaM2(
        html.match(/(?<![\d.,])\d[\d.,]{0,15}\s*(?:m²|m2|metros?\s*cuadrados)/i)?.[0] ??
          html.match(/superficie[:\s]+\d[\d.,]*/i)?.[0],
      );
    const photos = IdealistaScraper.extractPhotos(html);

    const comunidadCents = IdealistaScraper.extractFeeCents(html, /comunidad/i);
    const ibiCents = IdealistaScraper.extractFeeCents(html, /ibi/i);
    const fees: ScrapedListing['fees'] = [];
    if (comunidadCents)
      fees.push({
        key: 'comunidad',
        amountCents: comunidadCents,
        currency: currency ?? 'EUR',
        cadence: 'monthly',
      });
    if (ibiCents)
      fees.push({
        key: 'ibi',
        amountCents: ibiCents,
        currency: currency ?? 'EUR',
        cadence: 'annual',
      });

    return {
      source: 'idealista',
      address: 'Unknown address',
      priceCents,
      currency,
      pricePeriod,
      beds,
      baths,
      m2,
      fees: fees.length > 0 ? fees : undefined,
      photos,
    };
  }

  // ── helpers ──────────────────────────────────────────────────────

  private static extractPrice(
    html: string,
  ): ReturnType<typeof readPortalPrice> {
    const utag = IdealistaScraper.extractUtagData(html);
    if (utag.price !== undefined && utag.price > 0) {
      return { priceCents: Math.round(utag.price * 100), currency: 'EUR' };
    }
    // Fallback: look for price patterns like "250.000 €"
    return readPortalPrice(withoutTags(html).match(/(?<![\d.,])(?:\d{1,3}(?:[ \u00a0\u202f]\d{3}){1,3}|[\d.,]+)\s*€[^\d€]{0,12}/)?.[0]);
  }

  private static extractUtagData(html: string): {
    price?: number;
    beds?: number;
    baths?: number;
    m2?: number;
    propertyType?: string;
    operationType?: string;
  } {
    const block = blockAfter(html, UTAG_RE, '};');
    if (!block) return {};
    // SECURITY (H3): NEVER evaluate scraped page bytes as code. utag_data is
    // attacker-influenceable (compromised page / reflected listing field / MITM
    // on the unlocker fetch); a JS object literal can hide IIFEs, getters, or
    // comma-operator side effects that an evaluator would run with full worker
    // privileges (RCE). Instead, pull each KNOWN field out of the literal with a
    // scoped regex that only accepts a quoted string or a bare number value.
    // Anything else (a function call, parenthesised expression, etc.) simply
    // doesn't match and is dropped — it can never execute.
    // Match `key: "123"` / `key: '123'` / `key: 123` (or `.5`), capturing only
    // a simple scalar value. A value that is an expression (starts with `(`,
    // `function`, a bare identifier, etc.) does NOT match this pattern.
    const fieldValue = (key: string): string | undefined => {
      const re = new RegExp(
        String.raw`["']?${key}["']?\s*:\s*(?:"([^"\\]*)"|'([^'\\]*)'|(-?\d+(?:\.\d+)?))`,
      );
      const fm = block.match(re);
      if (!fm) return undefined;
      return fm[1] ?? fm[2] ?? fm[3];
    };

    const getStr = (key: string): string | undefined => {
      const v = fieldValue(key);
      return v !== undefined && v !== '' ? v : undefined;
    };
    const getNum = (key: string): number | undefined => {
      const v = fieldValue(key);
      if (v === undefined) return undefined;
      // Reuse asNumber (strips non-digits) for noisy numeric strings, but only
      // after the scalar-value regex above has already excluded any expression.
      const n = asNumber(v);
      return n;
    };

    return {
      price: getNum('product_price'),
      beds: getNum('product_rooms') ?? getNum('product_bedrooms'),
      baths: getNum('product_bathrooms'),
      m2: getNum('product_surface') ?? getNum('product_size'),
      propertyType: getStr('product_type'),
      operationType: getStr('product_operation_type'),
    };
  }

  private static extractFeatureNumber(
    html: string,
    labelRe: RegExp,
  ): number | undefined {
    const patterns = [
      // "3 dormitorios" — number before label
      new RegExp(String.raw`(?<!\d)(\d+)\s*(?:${labelRe.source})`, 'i'),
      // "dormitorios: 3" — label then number
      new RegExp(String.raw`(?:${labelRe.source})[:\s]+(\d+)`, 'i'),
    ];
    for (const re of patterns) {
      const m = html.match(re);
      if (m?.[1]) {
        const n = asNumber(m[1]);
        if (n !== undefined) return n;
      }
    }
    return undefined;
  }

  private static extractFeeCents(
    html: string,
    labelRe: RegExp,
  ): number | undefined {
    // Match patterns like "Comunidad: 85 €" or "IBI: 350 €/año"
    const pattern = new RegExp(
      String.raw`${labelRe.source}[:\s]*(\d+(?:[.,]\d+)?)\s*€`,
      'i',
    );
    const m = html.match(pattern);
    if (m?.[1]) return parseFeeEuros(m[1] + '€');
    return undefined;
  }

  private static extractPhotos(html: string): string[] {
    const urls = new Set<string>();
    for (const [url] of html.matchAll(URL_RE)) {
      const photo = GALLERY_PATH.test(url) && url.match(UP_TO_EXTENSION)?.[0];
      if (photo) urls.add(photo);
    }
    // og:image is the FALLBACK only — when the gallery regex found nothing.
    // Adding it unconditionally duplicates the first gallery photo (og:image is
    // usually the lead image already matched above).
    if (urls.size === 0) {
      for (const meta of tagAttributes(html, 'meta')) {
        const content = meta.get('property') === 'og:image' ? meta.get('content') : undefined;
        if (!content) continue;
        urls.add(content);
        break;
      }
    }
    return Array.from(urls);
  }

  // ── public scrape entry ──────────────────────────────────────────

  async scrape(url: string): Promise<NormalizedListing> {
    const html = await fetchUnlockedHtml(url, {
      country: 'ES',
      languages: ['es-ES', 'es'],
    });
    return usableListingOrThrow(html, IdealistaScraper.parseHtml, 'idealista');
  }
}

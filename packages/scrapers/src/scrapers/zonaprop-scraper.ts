import { parseAreaM2 } from './area';
import type { ListingScraper, ScrapedListing } from './types';
import { extractLdJsonGeo } from './ld-json-geo';
import { fetchUnlockedHtml } from './web-unlocker';
import { isChallengePage, usableListingOrThrow } from './challenge';
import { urlHostInAllowlist } from './host-allowlist';

/** Known Zonaprop registrable domain (Navent AR). */
const ZONAPROP_HOSTS = ['zonaprop.com.ar'] as const;

function strip(s: string | undefined): string | undefined {
  if (!s) return undefined;
  return s.replace(/\s+/g, ' ').trim();
}

function asNumber(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const n = Number(s.replace(/[^\d]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

// --- Address / title ---
const ADDR_RE =
  /class="[^"]*(?:title-location|location-address|section-location|data-location)[^"]*"[^>]*>([^<]+)/i;
const TITLE_FALLBACK = /<h1[^>]*>([^<]+)<\/h1>/i;

// --- Price ---
const PRICE_RE = /class="[^"]*price-value[^"]*"[^>]*>([^<]+)/i;
const ALT_PRICE_RE = /data-qa="POSTING_CARD_PRICE"[^>]*>([^<]+)/i;

// --- Basic features ---
const BEDS_RE = /(\d+)\s*dorm/i;
const BATHS_RE = /(\d+)\s*ba[nñ]o/i;
const SQM_TOTAL_RE = /(\d+(?:[.,]\d+)?)\s*m[²2]\s*(?:tot|$)/im;
const SQM_COVERED_RE = /(\d+(?:[.,]\d+)?)\s*m[²2]\s*cub/i;

// --- AR-specific ---
const AMBIENTES_RE = /(\d+)\s*ambiente/i;
const COCHERA_RE = /(\d+)\s*cochera/i;
const PISO_RE = /Piso\s+(\d+)/i;
const AGE_RE = /(A\s+estrenar|Reciclado|\d+\s*a[nñ]os?\b)/i;
// Match orientation in a details/features context -- the value often appears
// as a standalone token inside a span/li, not mid-sentence like "al frente".
const ORIENTATION_BLOCK_RE = /class="[^"]*section-details[^"]*"[^>]*>([\s\S]*?)<\/div>/i;
const ORIENTATION_RE = /\b(Frente|Contrafrente|Lateral)\b/;
const EXPENSAS_RE = /[Ee]xpensas[^$\d]*\$\s*([\d.]+)/;

// --- Photos ---
const PHOTO_RE_LAZY = /data-src="(https:\/\/img\.zonaprop\.com[^"]+)"/g;
const PHOTO_RE_SRC = /src="(https:\/\/img\.zonaprop\.com[^"]+)"/g;
const PHOTO_RE_JSONLD = /"(https:\/\/img\.zonaprop\.com[^"]+\.(?:jpg|jpeg|png|webp))"/gi;

// --- Amenities ---
const AMENITIES_BLOCK_RE = /class="[^"]*section-amenities[^"]*"[^>]*>([\s\S]*?)<\/div>/i;
const AMENITY_ITEM_RE = /<span[^>]*>([^<]+)<\/span>/g;

// --- Description ---
const DESCRIPTION_RE = /class="[^"]*section-description[^"]*"[^>]*>([^<]+)/i;

function parsePriceParts(raw: string): { priceCents?: number; currency?: string } {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  let currency: string | undefined;
  if (/USD|U\$S/i.test(cleaned)) currency = 'USD';
  else if (/ARS|\$/i.test(cleaned)) currency = 'ARS';

  const numStr = cleaned.replace(/[^\d.,]/g, '');
  // Zonaprop uses "." as thousands separator: "320.000" = 320000
  const normalized = numStr.replace(/\./g, '').replace(',', '.');
  const num = Number(normalized);
  const priceCents = Number.isFinite(num) && num > 0 ? Math.round(num * 100) : undefined;
  return { priceCents, currency };
}

function parseExpensasCents(raw: string): number | undefined {
  const match = raw.match(EXPENSAS_RE);
  if (!match?.[1]) return undefined;
  const normalized = match[1].replace(/\./g, '');
  const num = Number(normalized);
  return Number.isFinite(num) && num > 0 ? Math.round(num * 100) : undefined;
}

export class ZonapropScraper implements ListingScraper {
  readonly source = 'zonaprop';

  canHandle(url: string): boolean {
    // Exact registrable domain only (H3a). Open-TLD regex matched lookalikes
    // like zonaprop.evil.com / x.zonaprop.attacker.io.
    return urlHostInAllowlist(url, ZONAPROP_HOSTS);
  }

  /**
   * Parse a Zonaprop detail page. The modern page renders its data as
   * schema.org ld+json + a JSON price object (the class-based markup the
   * legacy regex reads no longer exists), so try the JSON path first and fall
   * back to the legacy regex for old/cached pages and the unit fixtures.
   */
  static parseHtml(html: string): ScrapedListing {
    const listing =
      ZonapropScraper.parseFromJson(html) ?? ZonapropScraper.parseLegacyHtml(html);
    // Attach a map pin if the page exposes one in its schema.org geo block.
    // Free and more accurate than geocoding; the worker geocodes the address
    // only when this comes back undefined.
    const geo = extractLdJsonGeo(html);
    if (geo) {
      listing.lat = geo.lat;
      listing.lng = geo.lng;
    }
    return listing;
  }

  /**
   * Collect the listing's photo gallery from the zonapropcdn image URLs. The
   * same photo id is served at several sizes (100x75 … 1200x1200); we keep one
   * 1200x1200 URL per id. The page also embeds *other* listings' photos
   * (recommendations) under different path prefixes, so we keep only the
   * prefix group with the most photos — the main gallery — and drop the rest.
   */
  private static extractCdnPhotos(html: string): string[] {
    const RE =
      /https:\/\/imgar\.zonapropcdn\.com\/avisos\/([0-9/]+?)\/\d+x\d+\/(\d+)\.jpg/g;
    const groups = new Map<string, string[]>();
    const seen = new Map<string, Set<string>>();
    for (const m of html.matchAll(RE)) {
      const prefix = m[1]!;
      const id = m[2]!;
      if (!groups.has(prefix)) {
        groups.set(prefix, []);
        seen.set(prefix, new Set());
      }
      const ids = seen.get(prefix)!;
      if (!ids.has(id)) {
        ids.add(id);
        groups.get(prefix)!.push(id);
      }
    }
    let best: { prefix: string; ids: string[] } | null = null;
    for (const [prefix, ids] of groups) {
      if (!best || ids.length > best.ids.length) best = { prefix, ids };
    }
    if (!best) return [];
    return best.ids.map(
      (id) => `https://imgar.zonapropcdn.com/avisos/${best!.prefix}/1200x1200/${id}.jpg`,
    );
  }

  /**
   * Extract price + currency from the embedded JSON price object, e.g.
   * {"isoCode":"USD","currencyId":"2","currency":"USD","amount":1200,"formattedAmount":"1.200"}.
   * `amount` is in whole currency units, so cents = amount * 100.
   */
  private static extractJsonPrice(html: string): {
    priceCents?: number;
    currency?: string;
  } {
    const m = html.match(/"currency":"([A-Z]{3})","amount":(\d+),"formattedAmount"/);
    if (!m) return {};
    const currency = m[1]!;
    const amount = Number(m[2]);
    if (!Number.isFinite(amount) || amount <= 0) return { currency };
    return { priceCents: Math.round(amount * 100), currency };
  }

  /**
   * Extract the operation type from the page JSON, e.g. `"operationType":
   * {"name":"alquiler"}`. Zonaprop uses Spanish labels: venta=sale,
   * alquiler=rent, alquiler temporal=temporary. Returns undefined when absent.
   */
  private static extractOperationType(
    html: string,
  ): ScrapedListing['operationType'] {
    const m = html.match(/"operationType":\s*\{\s*"name":\s*"([^"]+)"/i);
    const name = m?.[1]?.toLowerCase() ?? '';
    if (!name) return undefined;
    if (/temporal/.test(name)) return 'temporary';
    if (/alquiler|renta/.test(name)) return 'rent';
    if (/venta|compra/.test(name)) return 'sale';
    return undefined;
  }

  /**
   * Modern JSON parser. Returns null when the page carries neither a
   * schema.org realty block nor any gallery photos — i.e. it's not a modern
   * Zonaprop detail page — so parseHtml can fall back to the legacy regex.
   */
  private static parseFromJson(html: string): ScrapedListing | null {
    const PROPERTY_TYPES: Record<string, ScrapedListing['propertyType']> = {
      Apartment: 'apartment',
      House: 'house',
      SingleFamilyResidence: 'house',
      Residence: 'apartment',
    };

    let realty: Record<string, unknown> | null = null;
    for (const m of html.matchAll(
      /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g,
    )) {
      try {
        const j = JSON.parse(m[1]!.trim()) as Record<string, unknown>;
        const t = String(j['@type'] ?? '');
        if (t in PROPERTY_TYPES || /Apartment|House|Residence/.test(t)) {
          realty = j;
          break;
        }
      } catch {
        // skip non-JSON / malformed blocks
      }
    }

    const photos = ZonapropScraper.extractCdnPhotos(html);
    if (!realty && photos.length === 0) return null;

    const { priceCents, currency } = ZonapropScraper.extractJsonPrice(html);
    const addr = (realty?.address as Record<string, unknown> | undefined) ?? {};
    const num = (v: unknown): number | undefined =>
      typeof v === 'number' && Number.isFinite(v) ? v : undefined;
    const rooms = num(realty?.numberOfRooms);
    const floorSize = realty?.floorSize as { value?: unknown } | undefined;
    const rawType = String(realty?.['@type'] ?? '');

    // The ld+json block is sparse (no amenities, parking, floor, age,
    // orientation, covered-m²). Those richer fields live in the class-based
    // HTML, so run the legacy regex too and merge its extras in — JSON values
    // win for the core fields, legacy fills the gaps.
    const legacy = ZonapropScraper.parseLegacyHtml(html);

    return {
      source: 'zonaprop',
      // The headline (realty.name) is the listing title; streetAddress is the
      // address. When there's no streetAddress, address falls back to the name.
      title: strip(realty?.name as string | undefined),
      address: strip(addr.streetAddress as string | undefined) ?? strip(realty?.name as string | undefined),
      neighborhood: strip(addr.addressRegion as string | undefined) ?? legacy.neighborhood,
      propertyType: realty ? (PROPERTY_TYPES[rawType] ?? 'apartment') : undefined,
      operationType: ZonapropScraper.extractOperationType(html),
      priceCents,
      currency,
      beds: num(realty?.numberOfBedrooms),
      baths: num(realty?.numberOfBathroomsTotal),
      m2: num(floorSize?.value) ?? legacy.m2,
      m2Covered: legacy.m2Covered,
      parkingSpots: legacy.parkingSpots,
      floor: legacy.floor,
      age: legacy.age,
      orientation: legacy.orientation,
      amenities: legacy.amenities,
      disposition: rooms ? `${rooms} ambientes` : legacy.disposition,
      expensasCents: parseExpensasCents(html),
      descriptionLong: strip(realty?.description as string | undefined) ?? legacy.descriptionLong,
      photos,
    };
  }

  private static parseLegacyHtml(html: string): ScrapedListing {
    const address =
      strip(html.match(ADDR_RE)?.[1]) ??
      strip(html.match(TITLE_FALLBACK)?.[1]) ??
      'Unknown address';

    const priceRaw =
      strip(html.match(PRICE_RE)?.[1]) ??
      strip(html.match(ALT_PRICE_RE)?.[1]);
    const { priceCents, currency } = priceRaw
      ? parsePriceParts(priceRaw)
      : { priceCents: undefined, currency: undefined };

    const beds = asNumber(html.match(BEDS_RE)?.[1]);
    const baths = asNumber(html.match(BATHS_RE)?.[1]);

    // Total m2 — try the explicit "tot" marker first, fall back to plain m2
    const sqmTotalMatch = html.match(SQM_TOTAL_RE);
    const sqmPlainMatch = html.match(/(\d+(?:[.,]\d+)?)\s*m[²2]/i);
    const m2 = parseAreaM2(sqmTotalMatch?.[1]) ?? parseAreaM2(sqmPlainMatch?.[1]);
    const m2Covered = parseAreaM2(html.match(SQM_COVERED_RE)?.[1]);

    // AR-specific fields
    const ambientesMatch = html.match(AMBIENTES_RE);
    const disposition = ambientesMatch ? `${ambientesMatch[1]} ambientes` : undefined;

    const cocheraMatch = html.match(COCHERA_RE);
    const parkingSpots = cocheraMatch ? asNumber(cocheraMatch[1]) : undefined;

    const pisoMatch = html.match(PISO_RE);
    const floor = pisoMatch ? `Piso ${pisoMatch[1]}` : undefined;

    const ageMatch = html.match(AGE_RE);
    const age = ageMatch ? strip(ageMatch[1]) : undefined;

    // Search for orientation in the details block first to avoid false positives
    // like "al frente" in description text.
    const detailsBlock = html.match(ORIENTATION_BLOCK_RE)?.[1] ?? '';
    const orientationMatch = detailsBlock.match(ORIENTATION_RE) ?? html.match(/<span[^>]*>\s*(Frente|Contrafrente|Lateral)\s*<\/span>/);
    const orientation = orientationMatch ? strip(orientationMatch[1]) : undefined;

    const expensasCents = parseExpensasCents(html);

    // Neighborhood from comma-separated address parts (2nd segment)
    const addressParts = address.split(',').map((s) => s.trim());
    const neighborhood = addressParts.length >= 2 ? addressParts[1] : undefined;

    // Amenities
    const amenitiesBlockMatch = html.match(AMENITIES_BLOCK_RE);
    const amenities: string[] = [];
    if (amenitiesBlockMatch?.[1]) {
      for (const m of amenitiesBlockMatch[1].matchAll(AMENITY_ITEM_RE)) {
        const name = strip(m[1]);
        if (name) amenities.push(name);
      }
    }

    // Description
    const descriptionMatch = html.match(DESCRIPTION_RE);
    const descriptionLong = strip(descriptionMatch?.[1]);

    // Photos: prefer the deduped modern-CDN extractor (one size per photo id,
    // main gallery only). Fall back to the legacy img.zonaprop.com regex set
    // when the page serves no modern-CDN photos — older listings and the inline
    // fixture, whose host differs from the modern imgar.zonapropcdn.com CDN.
    const cdn = ZonapropScraper.extractCdnPhotos(html);
    const photoUrls = new Set<string>();
    for (const m of html.matchAll(PHOTO_RE_LAZY)) photoUrls.add(m[1]!);
    for (const m of html.matchAll(PHOTO_RE_SRC)) photoUrls.add(m[1]!);
    for (const m of html.matchAll(PHOTO_RE_JSONLD)) photoUrls.add(m[1]!);
    const photos = cdn.length > 0 ? cdn : Array.from(photoUrls);

    return {
      source: 'zonaprop',
      address,
      neighborhood,
      priceCents,
      currency,
      beds,
      baths,
      m2,
      m2Covered,
      parkingSpots,
      floor,
      age,
      orientation,
      disposition,
      expensasCents,
      amenities: amenities.length > 0 ? amenities : undefined,
      descriptionLong,
      photos,
    };
  }

  async scrape(url: string): Promise<ScrapedListing> {
    const html = await fetchUnlockedHtml(url, { country: 'AR', languages: ['es-AR', 'es'] });
    const probe = ZonapropScraper.parseFromJson(html);
    console.log(
      `[zonaprop] unlocked ${html.length} bytes; challenge=${isChallengePage(html)} ` +
        `address=${probe?.address ? 'yes' : 'no'} photos=${probe?.photos.length ?? 0}`,
    );
    return usableListingOrThrow(html, ZonapropScraper.parseHtml, 'zonaprop');
  }
}

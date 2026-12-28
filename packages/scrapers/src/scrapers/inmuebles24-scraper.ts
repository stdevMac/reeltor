import { parseAreaM2 } from './area';
import type { ListingScraper, NormalizedListing, ScrapedListing } from './types';
import { blockAfter, jsonLdBlocks } from './html';
import { normalizeListing } from './normalize-listing';
import { labelledFee } from './labelled-fee';
import { readPortalPrice } from './pasted-amounts';
import { extractLdJsonGeo } from './ld-json-geo';
import { pickOwnGallery } from './navent-gallery';
import { pinPhotoHosts, PHOTO_CDN_DOMAINS } from './pin-photo-host';
import { fetchUnlockedHtml } from './web-unlocker';
import { isChallengePage, usableListingOrThrow } from './challenge';
import { urlHostInAllowlist } from './host-allowlist';

const INMUEBLES24_HOSTS = ['inmuebles24.com', 'inmuebles24.com.mx'] as const;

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
  /class="[^"<>]{0,200}(?:title-location|location-address|section-location|data-location)[^"<>]{0,200}"[^<>]{0,500}>([^<]+)/i;
const TITLE_FALLBACK = /<h1[^<>]*>([^<]+)<\/h1>/i;

// --- Price ---
const PRICE_RE = /class="[^"<>]{0,200}price-value[^"<>]{0,200}"[^<>]{0,500}>([^<]+)/i;
const ALT_PRICE_RE = /data-qa="POSTING_CARD_PRICE"[^<>]{0,500}>([^<]+)/i;

// --- Basic features (Spanish labels used in Mexico) ---
const BEDS_RE = /(?<!\d)(\d+)\s*(?:dorm|recámar?as?)/i;
const BATHS_RE = /(?<!\d)(\d+)\s*ba[nñ]o/i;
const SQM_TOTAL_RE = /(?<![\d.,])(\d[\d.,]{0,15})\s*m[²2]\s*(?:tot|$)/im;
const SQM_COVERED_RE = /(?<![\d.,])(\d[\d.,]{0,15})\s*m[²2]\s*cub/i;

// --- Photos ---

// --- Amenities ---
const AMENITIES_BLOCK_RE = /class="[^"<>]{0,200}section-amenities[^"<>]{0,200}"[^<>]{0,500}>/i;
const AMENITY_ITEM_RE = /<span[^<>]*>([^<]+)<\/span>/g;

// --- Description ---
const DESCRIPTION_RE = /class="[^"<>]{0,200}section-description[^"<>]{0,200}"[^<>]{0,500}>([^<]+)/i;

// --- Parking ---
const ESTACIONAMIENTO_RE = /(?<!\d)(\d+)\s*estacionamiento/i;

// --- Floor ---
const PISO_RE = /Piso\s+(\d+)/i;

// --- Age ---
const AGE_RE = /(A\s+estrenar|(?<!\d)\d+\s*a[nñ]os?\b)/i;

export class Inmuebles24Scraper implements ListingScraper {
  readonly source = 'inmuebles24';

  canHandle(url: string): boolean {
    return urlHostInAllowlist(url, INMUEBLES24_HOSTS);
  }

  static parseHtml(html: string, url?: string): NormalizedListing {
    const listing =
      Inmuebles24Scraper.parseFromJson(html, url) ?? Inmuebles24Scraper.parseFromDom(html, url);
    listing.photos = pinPhotoHosts(listing.photos, PHOTO_CDN_DOMAINS.inmuebles24);
    const geo = extractLdJsonGeo(html);
    if (geo) {
      listing.lat = geo.lat;
      listing.lng = geo.lng;
    }
    return normalizeListing(listing);
  }

  /**
   * Collect photo URLs from the Navent CDN. The same Navent engine that
   * powers Zonaprop also powers Inmuebles24 — photos live on a Navent-branded
   * CDN (naventcdn.com) or inmuebles24.com. We pick the largest-resolution
   * variant per image id by collecting from known photo patterns.
   */
  private static extractCdnPhotos(html: string, url?: string): string[] {
    // Real gallery photos live under /avisos/<numeric/path>/<WxH>/<id>.<ext> on
    // the Navent CDN, served at MANY sizes (100x75 … 1200x1200) plus /resize/
    // variants. A naive "any naventcdn image" match returns the same photo 6-7×
    // over AND sweeps in UI chrome (/ficha/… premium badges), agency logos
    // (/empresas/…) and map tiles. So: anchor to /avisos/, keep ONE 1200x1200
    // URL per photo id, and when the page embeds other listings' galleries keep
    // only this posting's group. Mirrors ZonapropScraper.
    const RE =
      /https:\/\/([a-z0-9.-]*naventcdn\.com)\/avisos\/(?:resize\/)?((?:\d+\/)+\d+)\/\d+x\d+\/(\d+)\.(?:jpg|jpeg|png|webp)/gi;
    const groups = new Map<string, { host: string; ids: string[]; seen: Set<string> }>();
    for (const m of html.matchAll(RE)) {
      const host = m[1]!;
      const prefix = m[2]!;
      const id = m[3]!;
      let g = groups.get(prefix);
      if (!g) {
        g = { host, ids: [], seen: new Set() };
        groups.set(prefix, g);
      }
      if (!g.seen.has(id)) {
        g.seen.add(id);
        g.ids.push(id);
      }
    }
    const own = pickOwnGallery(html, groups, url);
    if (!own) return [];
    return own.group.ids.map(
      (id) => `https://${own.group.host}/avisos/${own.prefix}/1200x1200/${id}.jpg`,
    );
  }

  /**
   * Extract price + currency from the embedded JSON price object. Navent
   * engine embeds a structure like Zonaprop:
   * {"isoCode":"MXN","currencyId":"1","currency":"MXN","amount":2500000,"formattedAmount":"2,500,000"}
   */
  private static extractJsonPrice(html: string): {
    priceCents?: number;
    currency?: string;
  } {
    // `[^}]*?` (not `.*?`) keeps `amount` inside the SAME JSON object as
    // `isoCode`, so a later object's amount can't leak across `}` boundaries.
    // `[\d.]+` keeps decimal amounts (e.g. 250000.50) that a bare `\d+` drops.
    const m = html.match(/"isoCode":"([A-Z]{3})"[^}]{0,300}?"amount":([\d.]+),"formattedAmount"/);
    if (!m) return {};
    const currency = m[1]!;
    const amount = Number(m[2]);
    if (!Number.isFinite(amount) || amount <= 0) return { currency };
    return { priceCents: Math.round(amount * 100), currency };
  }

  /**
   * Extract the operation type from the page JSON, e.g. `"operationType":
   * {"name":"renta"}`. Mexico uses "venta" (sale), "renta" (rent).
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

  private static parseFromJson(html: string, url?: string): ScrapedListing | null {
    const PROPERTY_TYPES: Record<string, ScrapedListing['propertyType']> = {
      Apartment: 'apartment',
      House: 'house',
      SingleFamilyResidence: 'house',
      Residence: 'apartment',
    };

    let realty: Record<string, unknown> | null = null;
    for (const block of jsonLdBlocks(html)) {
      try {
        const j = JSON.parse(block.trim()) as Record<string, unknown>;
        const t = String(j['@type'] ?? '');
        if (t in PROPERTY_TYPES || /Apartment|House|Residence/.test(t)) {
          realty = j;
          break;
        }
      } catch {
        // skip non-JSON / malformed blocks
      }
    }

    const photos = Inmuebles24Scraper.extractCdnPhotos(html, url);
    if (!realty && photos.length === 0) return null;

    const { priceCents, currency } = Inmuebles24Scraper.extractJsonPrice(html);
    const addr = (realty?.address as Record<string, unknown> | undefined) ?? {};
    const num = (v: unknown): number | undefined =>
      typeof v === 'number' && Number.isFinite(v) ? v : undefined;
    const rooms = num(realty?.numberOfRooms);
    const floorSize = realty?.floorSize as { value?: unknown } | undefined;
    const rawType = String(realty?.['@type'] ?? '');

    // Merge DOM extras (mantenimiento, amenities, parking, floor) into
    // the JSON parse — JSON values win for core fields, DOM fills gaps.
    const dom = Inmuebles24Scraper.parseFromDom(html, url);

    // Billed in pesos even when the home is priced in dollars.
    const mantenimiento = labelledFee(html, 'mantenimiento', 'MXN');
    const fees = mantenimiento
      ? [{ key: 'mantenimiento', ...mantenimiento, cadence: 'monthly' as const }]
      : undefined;

    return {
      source: 'inmuebles24',
      title: strip(realty?.name as string | undefined) ?? dom.title,
      address: strip(addr.streetAddress as string | undefined) ?? strip(realty?.name as string | undefined) ?? dom.address,
      neighborhood: strip(addr.addressRegion as string | undefined) ?? dom.neighborhood,
      propertyType: realty ? (PROPERTY_TYPES[rawType] ?? 'apartment') : undefined,
      operationType: Inmuebles24Scraper.extractOperationType(html),
      priceCents: priceCents ?? dom.priceCents,
      currency: currency ?? dom.currency,
      pricePeriod: priceCents == null ? dom.pricePeriod : undefined,
      beds: num(realty?.numberOfBedrooms) ?? dom.beds,
      baths: num(realty?.numberOfBathroomsTotal) ?? dom.baths,
      m2: num(floorSize?.value) ?? dom.m2,
      m2Covered: dom.m2Covered,
      parkingSpots: dom.parkingSpots,
      floor: dom.floor,
      age: dom.age,
      amenities: dom.amenities,
      disposition: rooms ? `${rooms} recámaras` : dom.disposition,
      expensasCents: mantenimiento?.amountCents, // mapped to legacy field
      fees,
      descriptionLong: strip(realty?.description as string | undefined) ?? dom.descriptionLong,
      photos,
    };
  }

  private static parseFromDom(html: string, url?: string): ScrapedListing {
    const address =
      strip(html.match(ADDR_RE)?.[1]) ??
      strip(html.match(TITLE_FALLBACK)?.[1]) ??
      'Unknown address';

    const priceRaw =
      strip(html.match(PRICE_RE)?.[1]) ??
      strip(html.match(ALT_PRICE_RE)?.[1]);
    const { priceCents, currency, pricePeriod } = readPortalPrice(priceRaw, 'MXN');

    const beds = asNumber(html.match(BEDS_RE)?.[1]);
    const baths = asNumber(html.match(BATHS_RE)?.[1]);

    const sqmTotalMatch = html.match(SQM_TOTAL_RE);
    const sqmPlainMatch = html.match(/(?<![\d.,])(\d[\d.,]{0,15})\s*m[²2]/i);
    const m2 = parseAreaM2(sqmTotalMatch?.[1]) ?? parseAreaM2(sqmPlainMatch?.[1]);
    const m2Covered = parseAreaM2(html.match(SQM_COVERED_RE)?.[1]);

    const estacionamientoMatch = html.match(ESTACIONAMIENTO_RE);
    const parkingSpots = estacionamientoMatch ? asNumber(estacionamientoMatch[1]) : undefined;

    const pisoMatch = html.match(PISO_RE);
    const floor = pisoMatch ? `Piso ${pisoMatch[1]}` : undefined;

    const ageMatch = html.match(AGE_RE);
    const age = ageMatch ? strip(ageMatch[1]) : undefined;

    const mantenimiento = labelledFee(html, 'mantenimiento', 'MXN');

    // Neighborhood from comma-separated address parts (2nd segment)
    const addressParts = address.split(',').map((s) => s.trim());
    const neighborhood = addressParts.length >= 2 ? addressParts[1] : undefined;

    // Amenities
    const amenitiesBlock = blockAfter(html, AMENITIES_BLOCK_RE, '</div>');
    const amenities: string[] = [];
    if (amenitiesBlock) {
      for (const m of amenitiesBlock.matchAll(AMENITY_ITEM_RE)) {
        const name = strip(m[1]);
        if (name) amenities.push(name);
      }
    }

    // Description
    const descriptionMatch = html.match(DESCRIPTION_RE);
    const descriptionLong = strip(descriptionMatch?.[1]);

    // Photos: route through extractCdnPhotos (same as the JSON path) so the DOM
    // fallback also anchors to /avisos/, keeps ONE size per photo id, and drops
    // UI chrome / agency logos — the old broad src/data-src/JSON-LD regexes
    // returned each photo 6-7× plus non-listing assets.
    const photos = Inmuebles24Scraper.extractCdnPhotos(html, url);

    const fees = mantenimiento
      ? [{ key: 'mantenimiento', ...mantenimiento, cadence: 'monthly' as const }]
      : undefined;

    return {
      source: 'inmuebles24',
      address,
      neighborhood,
      priceCents,
      currency,
      pricePeriod,
      beds,
      baths,
      m2,
      m2Covered,
      parkingSpots,
      floor,
      age,
      expensasCents: mantenimiento?.amountCents,
      fees,
      amenities: amenities.length > 0 ? amenities : undefined,
      descriptionLong,
      photos,
    };
  }

  async scrape(url: string): Promise<NormalizedListing> {
    const html = await fetchUnlockedHtml(url, { country: 'MX', languages: ['es-MX', 'es'] });
    const probe = Inmuebles24Scraper.parseFromJson(html);
    console.log(
      `[inmuebles24] unlocked ${html.length} bytes; challenge=${isChallengePage(html)} ` +
        `address=${probe?.address ? 'yes' : 'no'} photos=${probe?.photos.length ?? 0}`,
    );
    return usableListingOrThrow(html, (page) => Inmuebles24Scraper.parseHtml(page, url), 'inmuebles24');
  }
}

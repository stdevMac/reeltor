import { M2_TO_SQFT } from '@reeltor/listings/markets';
import type { ListingScraper, ScrapedListing } from './types';
import { usableListingOrThrow } from './challenge';
import { extractLdJsonGeo } from './ld-json-geo';
import { fetchUnlockedHtml, type UnlockOpts } from './web-unlocker';

const REALTY_TYPES = new Set([
  'realestatelisting',
  'residence',
  'apartment',
  'house',
  'singlefamilyresidence',
  'accommodation',
  'place',
  'product',
  'offer',
]);

function strip(s: unknown): string | undefined {
  if (typeof s !== 'string') return undefined;
  const cleaned = s.replace(/\s+/g, ' ').trim();
  return cleaned.length > 0 ? cleaned : undefined;
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&#(?:x([0-9a-f]{1,6})|(\d{1,7}));/gi, (raw, hex?: string, dec?: string) => {
      const code = hex ? parseInt(hex, 16) : Number(dec);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : raw;
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function asPositiveNumber(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
  if (typeof v === 'string') {
    const cleaned = v.replace(/[^\d.,]/g, '');
    if (!cleaned) return undefined;
    let normalized: string;
    if (/^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(cleaned)) {
      // Dot-thousands with optional comma decimal: "250.000", "250.000.000", "1.250.000,50"
      normalized = cleaned.replace(/\./g, '').replace(',', '.');
    } else if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(cleaned)) {
      // Comma-thousands with optional dot decimal: "250,000", "1,250,000.50"
      normalized = cleaned.replace(/,/g, '');
    } else if (/^\d+,\d{1,2}$/.test(cleaned)) {
      // Single comma decimal without thousands separator: "120,5"
      normalized = cleaned.replace(',', '.');
    } else {
      normalized = cleaned.replace(/,/g, '');
    }
    const n = Number(normalized);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  }
  return undefined;
}

function getMetaContent(html: string, attr: 'property' | 'name', key: string): string | undefined {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re1 = new RegExp(
    `<meta[^>]+${attr}=["']${escaped}["'][^>]+content=(?:"([^"]+)"|'([^']+)')`,
    'i',
  );
  const re2 = new RegExp(
    `<meta[^>]+content=(?:"([^"]+)"|'([^']+)')[^>]+${attr}=["']${escaped}["']`,
    'i',
  );
  const m = html.match(re1) ?? html.match(re2);
  const match = m?.[1] ?? m?.[2];
  return match ? strip(decodeHtmlEntities(match)) : undefined;
}

function flattenJsonLdNodes(raw: unknown): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const obj = node as Record<string, unknown>;
    out.push(obj);
    if (Array.isArray(obj['@graph'])) visit(obj['@graph']);
    if (obj.mainEntity) visit(obj.mainEntity);
    if (obj.itemOffered) visit(obj.itemOffered);
  };
  visit(raw);
  return out;
}

function nodeTypes(obj: Record<string, unknown>): string[] {
  const raw = obj['@type'];
  if (typeof raw === 'string') return [raw.toLowerCase()];
  if (Array.isArray(raw)) {
    return raw.filter((v): v is string => typeof v === 'string').map((v) => v.toLowerCase());
  }
  return [];
}

function scoreRealtyNode(obj: Record<string, unknown>): number {
  const types = nodeTypes(obj);
  let score = 0;
  for (const t of types) {
    if (t === 'realestatelisting') score += 10;
    else if (t === 'apartment' || t === 'house' || t === 'singlefamilyresidence') score += 9;
    else if (t === 'residence' || t === 'accommodation') score += 8;
    else if (t === 'product' || t === 'offer') score += 4;
    else if (REALTY_TYPES.has(t)) score += 3;
  }
  if (obj.address) score += 3;
  if (obj.offers || obj.price) score += 3;
  if (obj.floorSize) score += 2;
  if (obj.numberOfBedrooms != null || obj.numberOfRooms != null) score += 2;
  if (obj.image) score += 1;
  return score;
}

function collectImagesFromNode(image: unknown): string[] {
  const urls: string[] = [];
  const push = (u: unknown) => {
    if (typeof u === 'string' && /^https?:\/\//i.test(u.trim())) {
      urls.push(u.trim());
    } else if (u && typeof u === 'object') {
      const obj = u as Record<string, unknown>;
      if (typeof obj.url === 'string') push(obj.url);
      else if (typeof obj.contentUrl === 'string') push(obj.contentUrl);
    }
  };
  if (Array.isArray(image)) {
    for (const item of image) push(item);
  } else {
    push(image);
  }
  return urls;
}

function inferPropertyType(
  types: string[],
  text: string,
): ScrapedListing['propertyType'] {
  if (types.includes('apartment')) return 'apartment';
  if (types.includes('house') || types.includes('singlefamilyresidence')) return 'house';
  if (/\b(apartment|flat|condo|departamento|apartamento|piso)\b/i.test(text)) {
    return 'apartment';
  }
  if (/\b(house|villa|townhouse|casa|chalet)\b/i.test(text)) return 'house';
  if (/\b(land|lot|terreno|lote)\b/i.test(text)) return 'land';
  if (/\b(office|commercial|comercial|oficina|local)\b/i.test(text)) return 'commercial';
  return undefined;
}

function inferOperationType(text: string): ScrapedListing['operationType'] {
  if (/\b(short[- ]term|temporary|temporal|temporada|vacation)\b/i.test(text)) {
    return 'temporary';
  }
  if (/\b(for rent|to rent|to let|rental|alquiler|renta|aluguel|loca[cç][aã]o)\b/i.test(text)) {
    return 'rent';
  }
  if (/\b(for sale|venta|venda|buy)\b/i.test(text)) {
    return 'sale';
  }
  return undefined;
}

function isLikelyLogoOrIcon(url: string): boolean {
  return /(?:favicon|sprite|apple-touch-icon|\/logo[._-])/i.test(url);
}

/**
 * Universal fallback scraper using standard Schema.org JSON-LD + OpenGraph
 * metadata. Works across hundreds of real-estate portals and independent
 * brokerage sites worldwide at $0 via Rung 0 direct HTTP.
 */
export class GenericJsonLdScraper implements ListingScraper {
  readonly source = 'generic';

  canHandle(url: string): boolean {
    try {
      const parsed = new URL(url);
      return (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        parsed.hostname.length > 0
      );
    } catch {
      return false;
    }
  }

  static parseHtml(html: string): ScrapedListing {
    const nodes: Array<Record<string, unknown>> = [];
    for (const m of html.matchAll(
      /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
    )) {
      try {
        const parsed = JSON.parse(m[1]!.trim());
        nodes.push(...flattenJsonLdNodes(parsed));
      } catch {
        // skip malformed JSON-LD block
      }
    }

    nodes.sort((a, b) => scoreRealtyNode(b) - scoreRealtyNode(a));
    const best = nodes[0] && scoreRealtyNode(nodes[0]) > 0 ? nodes[0] : null;
    const offerNode =
      (best?.offers && typeof best.offers === 'object'
        ? (Array.isArray(best.offers) ? best.offers[0] : best.offers)
        : nodes.find((n) => nodeTypes(n).includes('offer'))) as
        | Record<string, unknown>
        | undefined;

    const ogTitle = getMetaContent(html, 'property', 'og:title');
    const titleTag = strip(
      decodeHtmlEntities(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? ''),
    );
    const title = strip(best?.name) ?? ogTitle ?? titleTag;

    const addrRaw = best?.address;
    let address: string | undefined;
    let neighborhood: string | undefined;
    if (typeof addrRaw === 'string') {
      address = strip(addrRaw);
    } else if (addrRaw && typeof addrRaw === 'object') {
      const a = addrRaw as Record<string, unknown>;
      const street = strip(a.streetAddress);
      const locality = strip(a.addressLocality);
      const region = strip(a.addressRegion);
      neighborhood = locality ?? region;
      address = [street, locality, region].filter(Boolean).join(', ') || undefined;
    }
    if (!address) {
      address = title ?? 'Unknown address';
    }

    const priceSpec = offerNode?.priceSpecification as
      | Record<string, unknown>
      | undefined;
    const rawPrice =
      offerNode?.price ?? priceSpec?.price ?? best?.price;
    const priceNum = asPositiveNumber(rawPrice);
    const priceCents = priceNum != null ? Math.round(priceNum * 100) : undefined;
    const currency =
      strip(offerNode?.priceCurrency)?.toUpperCase() ??
      strip(priceSpec?.priceCurrency)?.toUpperCase() ??
      strip(best?.priceCurrency)?.toUpperCase() ??
      getMetaContent(html, 'property', 'product:price:currency')?.toUpperCase();

    const beds = asPositiveNumber(
      best?.numberOfBedrooms ?? best?.numberOfRooms,
    );
    const baths = asPositiveNumber(
      best?.numberOfBathroomsTotal ?? best?.numberOfFullBathrooms,
    );

    const floorSize = best?.floorSize as Record<string, unknown> | undefined;
    const sizeVal = asPositiveNumber(floorSize?.value ?? best?.floorSize);
    const unitCode = (
      strip(floorSize?.unitCode) ??
      strip(floorSize?.unitText) ??
      ''
    ).toLowerCase();
    const m2 =
      sizeVal != null
        ? /ftk|sqft|sq\.?\s*ft|square\s*f/i.test(unitCode)
          ? Math.round(sizeVal / M2_TO_SQFT)
          : Math.round(sizeVal)
        : undefined;

    const descriptionLong =
      strip(best?.description) ??
      getMetaContent(html, 'property', 'og:description') ??
      getMetaContent(html, 'name', 'description');

    const textForInference = [title ?? '', descriptionLong ?? '', address].join(' ');
    const propertyType = inferPropertyType(
      best ? nodeTypes(best) : [],
      textForInference,
    );
    const operationType = inferOperationType(textForInference);

    const photoSet = new Set<string>();
    for (const u of collectImagesFromNode(best?.image)) {
      if (!isLikelyLogoOrIcon(u)) photoSet.add(u);
    }
    for (const metaKey of ['og:image', 'og:image:secure_url', 'twitter:image']) {
      const m =
        getMetaContent(html, 'property', metaKey) ??
        getMetaContent(html, 'name', metaKey);
      if (m && /^https?:\/\//i.test(m) && !isLikelyLogoOrIcon(m)) {
        photoSet.add(m);
      }
    }

    const geo = extractLdJsonGeo(html);

    return {
      source: 'generic',
      title,
      address,
      neighborhood,
      propertyType,
      operationType,
      priceCents,
      currency: priceCents != null ? currency : undefined,
      beds: beds != null ? Math.round(beds) : undefined,
      baths: baths != null ? Math.round(baths) : undefined,
      m2,
      descriptionLong,
      photos: Array.from(photoSet),
      ...(geo ? { lat: geo.lat, lng: geo.lng } : {}),
    };
  }

  async scrape(
    url: string,
    opts: Partial<UnlockOpts> = {},
  ): Promise<ScrapedListing> {
    const html = await fetchUnlockedHtml(url, {
      country: opts.country ?? 'US',
      languages: opts.languages ?? ['en-US', 'en'],
      ...opts,
    });
    return usableListingOrThrow(html, GenericJsonLdScraper.parseHtml, 'generic');
  }
}

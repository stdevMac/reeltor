import { sqftToM2 } from '@reeltor/listings/markets';
import type { ListingScraper, NormalizedListing, RentPeriod } from './types';
import { usableListingOrThrow } from './challenge';
import { elements, jsonLdBlocks, MAX_LISTING_TEXT, tagAttributes } from './html';
import { extractLdJsonGeo, findGeo, isAgencyNode } from './ld-json-geo';
import { normalizeListing } from './normalize-listing';
import { parseAmount, readPortalPrice } from './pasted-amounts';
import { inferPropertyType } from './property-type';
import { inferOperationType } from './operation-type';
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
  const cleaned = s.slice(0, MAX_LISTING_TEXT).replace(/\s+/g, ' ').trim();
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

/** The first number of a value such as "85 m2", "1,250 sq ft" or "250.000". */
function asPositiveNumber(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : undefined;
  if (typeof v !== 'string') return undefined;
  const token = v.match(/\d{1,3}(?:[\s\u00a0\u202f]\d{3})+(?!\d)|\d[\d.,]*/)?.[0];
  return token ? parseAmount(token) : undefined;
}

/** Floor area in m²; empty when the page names a unit that is neither m² nor ft². */
function readFloorSize(floorSize: unknown): number | undefined {
  const size = (Array.isArray(floorSize) ? floorSize[0] : floorSize) as unknown;
  const obj = size && typeof size === 'object' ? (size as Record<string, unknown>) : { value: size };
  const value = asPositiveNumber(obj.value);
  if (value == null) return undefined;
  const written = typeof obj.value === 'string' ? obj.value.replace(/[\d.,\s\u00a0]+/, '') : '';
  const unit = strip(obj.unitCode) ?? strip(obj.unitText) ?? strip(written);
  if (!unit || /^(?:mtk|m2|m²|sqm|sq\.?\s*m|square\s*m|metros?|mts?)/i.test(unit)) return value;
  return /ftk|sq\.?\s*f|square\s*f|ft|feet|^sf$|pies/i.test(unit) ? sqftToM2(value) : undefined;
}

const UNIT_PERIODS: Array<[RegExp, RentPeriod]> = [
  [/^(?:mon|p1m)$|month|mes|mensual/i, 'month'],
  [/^(?:wee|p1w|p7d)$|week|seman/i, 'week'],
  [/^(?:ann|p1y|p12m)$|year|annu|año|ano|yr/i, 'year'],
  [/^(?:day|p1d)$|dai|night|día|dia|noche/i, 'day'],
];

function periodOfSpec(spec: Record<string, unknown> | undefined): RentPeriod | undefined {
  const reference = spec?.referenceQuantity as Record<string, unknown> | undefined;
  for (const raw of [spec?.unitCode, spec?.unitText, spec?.billingDuration, reference?.unitCode, reference?.unitText]) {
    const unit = strip(raw);
    const period = unit && UNIT_PERIODS.find(([re]) => re.test(unit))?.[1];
    if (period) return period;
  }
  return undefined;
}

function getMetaContent(html: string, attr: 'property' | 'name', key: string): string | undefined {
  for (const tag of tagAttributes(html, 'meta')) {
    const content = tag.get('content');
    if (content && tag.get(attr)?.toLowerCase() === key.toLowerCase()) {
      return strip(decodeHtmlEntities(content.slice(0, MAX_LISTING_TEXT)));
    }
  }
  return undefined;
}

function firstTitle(html: string): string {
  for (const { text } of elements(html, 'title')) return text.slice(0, MAX_LISTING_TEXT);
  return '';
}

/** Far more than the page of one property describes. */
const MAX_NODES = 5_000;

function flattenJsonLdNodes(raw: unknown): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object' || out.length >= MAX_NODES) return;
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
  if (isAgencyNode(obj)) return 0;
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

  static parseHtml(html: string): NormalizedListing {
    const nodes: Array<Record<string, unknown>> = [];
    for (const block of jsonLdBlocks(html)) {
      try {
        const parsed = JSON.parse(block.trim());
        for (const node of flattenJsonLdNodes(parsed)) nodes.push(node);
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
      decodeHtmlEntities(firstTitle(html)),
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

    const specs = [offerNode?.priceSpecification]
      .flat()
      .filter((v): v is Record<string, unknown> => v != null && typeof v === 'object');
    // The same rent is often given for several periods.
    const priceSpec = specs.find((spec) => periodOfSpec(spec) === 'month') ?? specs[0];
    const priceSource =
      priceSpec?.price != null && periodOfSpec(priceSpec) === 'month' ? priceSpec : offerNode;
    const rawPrice = priceSource?.price ?? priceSpec?.price ?? best?.price;
    const written = typeof rawPrice === 'string' ? readPortalPrice(rawPrice) : undefined;
    const priceNum = typeof rawPrice === 'number' ? asPositiveNumber(rawPrice) : undefined;
    const priceCents = written?.priceCents ?? (priceNum != null ? Math.round(priceNum * 100) : undefined);
    const pricePeriod = periodOfSpec(priceSpec) ?? periodOfSpec(offerNode) ?? written?.pricePeriod;
    const currency =
      strip(offerNode?.priceCurrency) ??
      strip(priceSpec?.priceCurrency) ??
      strip(best?.priceCurrency) ??
      written?.currency ??
      getMetaContent(html, 'property', 'product:price:currency');

    const beds = asPositiveNumber(best?.numberOfBedrooms);
    const baths = asPositiveNumber(
      best?.numberOfBathroomsTotal ?? best?.numberOfFullBathrooms,
    );

    const m2 = readFloorSize(best?.floorSize);

    const descriptionLong =
      strip(best?.description) ??
      getMetaContent(html, 'property', 'og:description') ??
      getMetaContent(html, 'name', 'description');

    const textForInference = [title ?? '', descriptionLong ?? '', address].join('\n').slice(0, MAX_LISTING_TEXT);
    const types = best ? nodeTypes(best) : [];
    const propertyType = types.includes('apartment')
      ? 'apartment'
      : types.includes('house') || types.includes('singlefamilyresidence')
        ? 'house'
        : inferPropertyType(textForInference, { beds });
    const operationType = /LeaseOut/i.test(String(offerNode?.businessFunction ?? ''))
      ? 'rent'
      : inferOperationType(textForInference);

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

    const geo = findGeo(best) ?? extractLdJsonGeo(html);

    return normalizeListing({
      source: 'generic',
      title,
      address,
      neighborhood,
      propertyType,
      operationType,
      priceCents,
      currency,
      pricePeriod,
      beds,
      baths,
      m2,
      descriptionLong,
      photos: Array.from(photoSet),
      ...(geo ? { lat: geo.lat, lng: geo.lng } : {}),
    });
  }

  async scrape(
    url: string,
    opts: Partial<UnlockOpts> = {},
  ): Promise<NormalizedListing> {
    const html = await fetchUnlockedHtml(url, {
      country: opts.country ?? 'US',
      languages: opts.languages ?? ['en-US', 'en'],
      ...opts,
    });
    return usableListingOrThrow(html, GenericJsonLdScraper.parseHtml, 'generic');
  }
}

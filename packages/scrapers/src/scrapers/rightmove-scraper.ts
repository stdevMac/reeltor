import type { ListingScraper, NormalizedListing, ScrapedListing } from './types';
import { elements, withoutTags } from './html';
import { normalizeListing } from './normalize-listing';
import { readPortalPrice } from './pasted-amounts';
import { firstAreaM2 } from './area';
import { pinPhotoHosts, PHOTO_CDN_DOMAINS } from './pin-photo-host';
import { fetchUnlockedHtml } from './web-unlocker';
import { usableListingOrThrow } from './challenge';
import { sqftToM2 } from '@reeltor/listings/markets';
import { urlHostInAllowlist } from './host-allowlist';

const RIGHTMOVE_HOSTS = ['rightmove.co.uk'] as const;

function strip(s: string | undefined): string | undefined {
  if (!s) return undefined;
  return s.replace(/\s+/g, ' ').trim();
}

function asNumber(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const n = Number(s.replace(/[^\d]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** Parse a formatted GBP string like "£38,000,000" into cents.
 *  Also handles unicode £ (\u00a3). */
function parseGbpStringToCents(raw: string): number | undefined {
  const amount = raw.match(/\d[\d,]*(?:\.\d+)?/)?.[0];
  if (!amount) return undefined;
  const n = Number(amount.replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : undefined;
}

/**
 * Rightmove PAGE_MODEL format:
 *   window.PAGE_MODEL = {"data": "[...JSON array...]", "encoding": "..."}
 *
 * `data` is a JSON-stringified array. arr[0] is an index map like
 * { propertyData: 1, metadata: 472, ... }. arr[1] is the propertyData
 * object where values are indices into `arr`. Even nested objects use
 * indices (e.g. prices.primaryPrice → arr[19] → "£38,000,000").
 *
 * An index is followed once: whatever number, string or boolean it lands on is
 * the value, even if that number is itself a valid position (`bedrooms: 332`
 * with `arr[332] = 3` means 3 bedrooms, not `arr[3]`).
 */

type PageModelArr = unknown[];

/** True if `v` is a positive integer that exists as a key in `arr`. */
function isArrayIndex(v: unknown, arr: PageModelArr): v is number {
  return (
    typeof v === 'number' &&
    Number.isFinite(v) &&
    Number.isInteger(v) &&
    v > 0 &&
    v < arr.length &&
    v in arr
  );
}

/** Far more values than a property has. */
const MAX_RESOLVED_VALUES = 50_000;

/**
 * Resolve a value whose integers are positions in the PAGE_MODEL array. Entries
 * that point at each other twice double with every level, so the total is capped.
 */
function resolve<T = unknown>(
  v: unknown,
  arr: PageModelArr,
  seen: readonly number[] = [],
  budget = { left: MAX_RESOLVED_VALUES },
): T {
  if (budget.left-- <= 0) return undefined as T;
  if (isArrayIndex(v, arr)) {
    // A malformed page can point back at itself; stop instead of overflowing.
    if (seen.includes(v)) return undefined as T;
    const target = arr[v];
    if (target === null || typeof target !== 'object') return target as T;
    return resolve(target, arr, [...seen, v], budget) as T;
  }
  if (Array.isArray(v)) {
    return v.map((el) => resolve(el, arr, seen, budget)) as T;
  }
  if (v != null && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      out[k] = resolve(val, arr, seen, budget);
    }
    return out as T;
  }
  return v as T;
}

export class RightmoveScraper implements ListingScraper {
  readonly source = 'rightmove';

  canHandle(url: string): boolean {
    return urlHostInAllowlist(url, RIGHTMOVE_HOSTS);
  }

  static parseHtml(html: string): NormalizedListing {
    const fromJson = RightmoveScraper.parseFromJson(html);
    const listing = fromJson ?? RightmoveScraper.parseFromDom(html);
    listing.photos = pinPhotoHosts(listing.photos, PHOTO_CDN_DOMAINS.rightmove);
    return normalizeListing(listing);
  }

  private static parseFromJson(html: string): ScrapedListing | null {
    // Find window.PAGE_MODEL or window.__PAGE_MODEL in any <script> tag
    for (const { text: content } of elements(html, 'script')) {
      const modelVar =
        content.includes('window.__PAGE_MODEL')
          ? 'window.__PAGE_MODEL'
          : content.includes('window.PAGE_MODEL')
            ? 'window.PAGE_MODEL'
            : null;
      if (!modelVar) continue;
      const eqIdx = content.indexOf('=', content.indexOf(modelVar));
      if (eqIdx === -1) continue;
      const braceIdx = content.indexOf('{', eqIdx);
      if (braceIdx === -1) continue;
      const objStr = extractBalancedObj(content, braceIdx);
      if (!objStr) continue;

      let pageModel: { data?: string };
      try {
        pageModel = JSON.parse(objStr) as { data?: string };
      } catch {
        continue;
      }

      if (!pageModel.data || typeof pageModel.data !== 'string') continue;

      let arr: PageModelArr;
      try {
        arr = JSON.parse(pageModel.data) as PageModelArr;
      } catch {
        continue;
      }

      if (!Array.isArray(arr) || arr.length < 2) continue;

      // arr[0] is the index map: { propertyData: 1, ... }
      const indexMap = arr[0] as Record<string, unknown>;
      const propertyDataIdx = indexMap.propertyData;
      if (
        typeof propertyDataIdx !== 'number' ||
        !Number.isInteger(propertyDataIdx) ||
        propertyDataIdx < 0 ||
        propertyDataIdx >= arr.length
      ) {
        continue;
      }

      // Resolve propertyData following all index chains
      const pd = resolve<Record<string, unknown>>(arr[propertyDataIdx], arr);

      return RightmoveScraper.buildFromResolvedModel(pd);
    }
    return null;
  }

  private static buildFromResolvedModel(
    pd: Record<string, unknown>,
  ): ScrapedListing {
    // --- beds / baths ---
    const beds =
      typeof pd.bedrooms === 'number' && pd.bedrooms > 0
        ? pd.bedrooms
        : undefined;
    const baths =
      typeof pd.bathrooms === 'number' && pd.bathrooms > 0
        ? pd.bathrooms
        : undefined;

    // --- price ---
    const prices = pd.prices as Record<string, unknown> | undefined;
    // The secondary price is the same rent for another period ("£1,950 pcm").
    const { priceCents, pricePeriod } = readPortalPrice(
      [prices?.primaryPrice, prices?.secondaryPrice].filter((p) => typeof p === 'string').join(' | '),
    );
    const isRental = pricePeriod != null || /let/i.test(String(pd.transactionType ?? ''));

    // --- sizings ---
    let m2: number | undefined;
    const sizings = pd.sizings as Array<Record<string, unknown>> | undefined;
    if (sizings && sizings.length > 0) {
      let sqm: number | undefined;
      let sqft: number | undefined;
      for (const s of sizings) {
        const unit = s.unit as string | undefined;
        const min = s.minimumSize;
        const max = s.maximumSize;
        const sizeVal =
          typeof max === 'number' &&
          Number.isFinite(max) &&
          max > 0
            ? max
            : typeof min === 'number' && Number.isFinite(min) && min > 0
              ? min
              : undefined;
        if (sizeVal == null) continue;
        if (unit === 'sqm') sqm = sizeVal;
        else if (unit === 'sqft') sqft = sizeVal;
      }
      // UK sizes are shown in ft², and the portal's m² figure is rounded.
      if (sqft != null) {
        m2 = sqftToM2(sqft);
      } else if (sqm != null) {
        m2 = Math.round(sqm * 100) / 100;
      }
    }

    // --- address ---
    const addr = pd.address as Record<string, unknown> | undefined;
    const address =
      strip(addr?.displayAddress as string | undefined) ?? 'Unknown address';
    const neighborhood =
      strip(addr?.district as string | undefined) ??
      strip(addr?.area as string | undefined);

    // --- location ---
    const loc = pd.location as Record<string, unknown> | undefined;
    const lat =
      typeof loc?.latitude === 'number' &&
      Number.isFinite(loc.latitude) &&
      loc.latitude >= -90 &&
      loc.latitude <= 90
        ? loc.latitude
        : undefined;
    const lng =
      typeof loc?.longitude === 'number' &&
      Number.isFinite(loc.longitude) &&
      loc.longitude >= -180 &&
      loc.longitude <= 180
        ? loc.longitude
        : undefined;

    // --- description ---
    const text = pd.text as Record<string, unknown> | undefined;
    const descriptionLong = strip(text?.description as string | undefined);

    // --- title ---
    const pTypeStr = strip(pd.propertySubType as string);
    let title: string | undefined;
    if (pTypeStr) {
      const parts: string[] = [];
      if (beds != null) parts.push(`${beds} bed`);
      parts.push(pTypeStr);
      parts.push(isRental ? 'to rent' : 'for sale');
      title = parts.join(' ');
    }

    // --- propertyType ---
    const propertyType = pTypeStr
      ? /flat|apartment/i.test(pTypeStr)
        ? ('apartment' as const)
        : /house|bungalow|cottage|townhouse|maisonette/i.test(pTypeStr)
          ? ('house' as const)
          : undefined
      : undefined;

    // --- images ---
    const images = pd.images as Array<Record<string, unknown>> | undefined;
    const photos: string[] = [];
    if (images && Array.isArray(images)) {
      for (const img of images) {
        if (img != null && typeof img === 'object' && 'url' in img) {
          const url = img.url;
          if (typeof url === 'string' && url.length > 0) {
            photos.push(url);
          }
        }
      }
    }

    // --- fees ---
    const fees = RightmoveScraper.extractFeesFromResolved(pd);

    return {
      source: 'rightmove',
      title,
      address,
      neighborhood,
      propertyType,
      ...(isRental ? { operationType: 'rent' as const } : {}),
      priceCents,
      currency: priceCents != null ? 'GBP' : undefined,
      pricePeriod,
      beds,
      baths,
      m2,
      descriptionLong,
      photos,
      lat: lat != null && lng != null ? lat : undefined,
      lng: lat != null && lng != null ? lng : undefined,
      fees: fees.length > 0 ? fees : undefined,
    };
  }

  private static extractFeesFromResolved(
    pd: Record<string, unknown>,
  ): Array<{ key: string; amountCents: number; currency: string; cadence: 'annual' }> {
    const fees: Array<{
      key: string;
      amountCents: number;
      currency: string;
      cadence: 'annual';
    }> = [];

    const feeStr = (v: unknown): string | undefined =>
      typeof v === 'string' ? v : undefined;

    const scAmt = feeStr(pd.annualServiceCharge) ?? feeStr(pd.serviceCharge);
    if (scAmt) {
      const scCents = parseGbpStringToCents(scAmt);
      if (scCents) {
        fees.push({
          key: 'service_charge',
          amountCents: scCents,
          currency: 'GBP',
          cadence: 'annual',
        });
      }
    }

    const grAmt = feeStr(pd.annualGroundRent) ?? feeStr(pd.groundRent);
    if (grAmt) {
      const grCents = parseGbpStringToCents(grAmt);
      if (grCents) {
        fees.push({
          key: 'ground_rent',
          amountCents: grCents,
          currency: 'GBP',
          cadence: 'annual',
        });
      }
    }

    return fees;
  }

  private static parseFromDom(html: string): ScrapedListing {
    const beds = asNumber(html.match(/bedrooms?[:\s]*(\d+)/i)?.[1]);
    const baths = asNumber(html.match(/bathrooms?[:\s]*(\d+)/i)?.[1]);

    const text = withoutTags(html);
    const { priceCents, pricePeriod } = readPortalPrice(text.match(/£\s*\d[\s\S]{0,60}/)?.[0]);

    let m2: number | undefined;
    const sqftMatch = html.match(/(?<![\d,])(\d[\d,]*)\s*sq\s*ft/i);
    if (sqftMatch?.[1]) {
      const sqft = Number(sqftMatch[1].replace(/,/g, ''));
      if (Number.isFinite(sqft) && sqft > 0) {
        m2 = sqftToM2(sqft);
      }
    }
    m2 ??= firstAreaM2(html.match(/(?<![\d.,])\d[\d.,]{0,15}\s*sq\.?\s*m/i)?.[0]);

    const photos: string[] = [];
    const imgRe = /https:\/\/media\.rightmove\.co\.uk\/[^"'\s>]+/gi;
    for (const m of html.matchAll(imgRe)) {
      photos.push(m[0]);
    }

    const fees: Array<{
      key: string;
      amountCents: number;
      currency: string;
      cadence: 'annual';
    }> = [];
    const scMatch = html.match(
      /service\s*charge[:\s]*£\s*([\d,]+)\s*(?:per\s+year|p\.?a\.?|annually|pa)/i,
    );
    if (scMatch?.[1]) {
      const amt = Number(scMatch[1].replace(/,/g, ''));
      if (Number.isFinite(amt) && amt > 0) {
        fees.push({
          key: 'service_charge',
          amountCents: Math.round(amt * 100),
          currency: 'GBP',
          cadence: 'annual',
        });
      }
    }
    const grMatch = html.match(
      /ground\s*rent[:\s]*£\s*([\d,]+)\s*(?:per\s+year|p\.?a\.?|annually|pa)/i,
    );
    if (grMatch?.[1]) {
      const amt = Number(grMatch[1].replace(/,/g, ''));
      if (Number.isFinite(amt) && amt > 0) {
        fees.push({
          key: 'ground_rent',
          amountCents: Math.round(amt * 100),
          currency: 'GBP',
          cadence: 'annual',
        });
      }
    }

    return {
      source: 'rightmove',
      address: 'Unknown address',
      priceCents,
      currency: priceCents != null ? 'GBP' : undefined,
      pricePeriod,
      beds,
      baths,
      m2,
      photos,
      fees: fees.length > 0 ? fees : undefined,
    };
  }

  async scrape(url: string): Promise<NormalizedListing> {
    const html = await fetchUnlockedHtml(url, {
      country: 'GB',
      languages: ['en-GB', 'en'],
    });
    return usableListingOrThrow(html, RightmoveScraper.parseHtml, 'rightmove');
  }
}

function extractBalancedObj(text: string, startIndex: number): string | null {
  if (text[startIndex] !== '{') return null;
  let depth = 0;
  for (let i = startIndex; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      depth--;
      if (depth === 0) return text.substring(startIndex, i + 1);
    }
  }
  return null;
}

import type { ListingScraper, ScrapedListing } from './types';
import { pinPhotoHosts, PHOTO_CDN_DOMAINS } from './pin-photo-host';
import { fetchUnlockedHtml } from './web-unlocker';
import { usableListingOrThrow } from './challenge';
import { M2_TO_SQFT } from '@reeltor/listings/markets';
import { urlHostInAllowlist } from './host-allowlist';

const DUBIZZLE_HOSTS = ['dubizzle.com'] as const;

function strip(s: string | undefined): string | undefined {
  if (!s) return undefined;
  return s.replace(/\s+/g, ' ').trim();
}

function asNumber(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const n = Number(s.replace(/[^\d]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export class DubizzleScraper implements ListingScraper {
  readonly source = 'dubizzle';

  canHandle(url: string): boolean {
    return urlHostInAllowlist(url, DUBIZZLE_HOSTS);
  }

  static parseHtml(html: string): ScrapedListing {
    const fromJson = DubizzleScraper.parseFromJson(html);
    const listing = fromJson ?? DubizzleScraper.parseFromDom(html);
    listing.photos = pinPhotoHosts(listing.photos, PHOTO_CDN_DOMAINS.dubizzle);
    return listing;
  }

  private static parseFromJson(html: string): ScrapedListing | null {
    const match = html.match(
      /<script id="__NEXT_DATA__"[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/i,
    );
    if (!match?.[1]) return null;

    let data: Record<string, unknown>;
    try {
      data = JSON.parse(match[1].trim());
    } catch {
      return null;
    }

    const props = (data as Record<string, unknown>).props as Record<string, unknown> | undefined;
    const pageProps = props?.pageProps as Record<string, unknown> | undefined;
    const reduxWrapperActions = pageProps?.reduxWrapperActionsGIPP;
    if (!Array.isArray(reduxWrapperActions)) return null;

    const fulfilledAction = reduxWrapperActions.find(
      (a: unknown) =>
        typeof a === 'object' && a !== null &&
        (a as Record<string, unknown>).type === 'listings/detailPropertyRequest/fulfilled',
    ) as Record<string, unknown> | undefined;
    if (!fulfilledAction) return null;

    const payload = fulfilledAction.payload as Record<string, unknown> | undefined;
    if (!payload) return null;

    const priceRaw = payload.price;
    const priceCents =
      typeof priceRaw === 'number' && priceRaw > 0 ? Math.round(priceRaw * 100) : undefined;
    // Prefer the payload's own currency; fall back to AED (the UAE default)
    // only when it's absent, so a non-AED listing isn't mislabeled.
    const payloadCurrency =
      typeof payload.currency === 'string' && payload.currency.trim()
        ? payload.currency.trim().toUpperCase()
        : undefined;

    const sizeRaw = payload.size;
    const m2 =
      typeof sizeRaw === 'number' && sizeRaw > 0
        ? Math.round(sizeRaw / M2_TO_SQFT)
        : undefined;

    const beds = asNumber(
      payload.bedrooms != null ? String(payload.bedrooms) : undefined,
    );
    const baths = asNumber(
      payload.bathrooms != null ? String(payload.bathrooms) : undefined,
    );

    const name = payload.name as Record<string, unknown> | undefined;
    const title = strip(
      typeof name?.en === 'string' ? name.en : undefined,
    );

    const description = payload.description as Record<string, unknown> | undefined;
    const descriptionLong = strip(
      typeof description?.en === 'string' ? description.en : undefined,
    );

    const locationPath = Array.isArray(payload.location_path) ? payload.location_path : [];
    const address = locationPath
      .map((entry: unknown) => {
        const nameObj = (entry as Record<string, unknown> | undefined)?.name as Record<string, unknown> | undefined;
        return typeof nameObj?.en === 'string' ? nameObj.en : undefined;
      })
      .filter((s): s is string => typeof s === 'string' && s.length > 0)
      .join(', ') || 'Unknown address';

    const coords = payload.coordinates as Record<string, unknown> | undefined;
    const lat = typeof coords?.lat === 'number' ? coords.lat : undefined;
    const lng = typeof coords?.lng === 'number' ? coords.lng : undefined;

    const photosSrc = Array.isArray(payload.photos) ? payload.photos : [];
    const photos = photosSrc
      .map((p: unknown) => {
        const o = p as Record<string, unknown> | undefined;
        if (typeof o?.main === 'string' && o.main.length > 0) return o.main;
        return null;
      })
      .filter((u): u is string => typeof u === 'string' && u.length > 0);

    // Operation type from the listing section, e.g. "property-for-rent" /
    // "property-for-sale". Without it the app can't tell rent from sale (so a
    // per-year rent price would be treated as a sale price).
    const sectionSlug =
      typeof payload.section_slug === 'string' ? payload.section_slug.toLowerCase() : '';
    const operationType: ScrapedListing['operationType'] = /rent/.test(sectionSlug)
      ? 'rent'
      : /sale/.test(sectionSlug)
        ? 'sale'
        : undefined;

    return {
      source: 'dubizzle',
      title,
      address,
      operationType,
      priceCents,
      currency: priceCents != null ? (payloadCurrency ?? 'AED') : undefined,
      beds,
      baths,
      m2,
      descriptionLong,
      photos,
      ...(lat != null && lng != null ? { lat, lng } : {}),
    };
  }

  private static parseFromDom(_html: string): ScrapedListing {
    return {
      source: 'dubizzle',
      address: 'Unknown address',
      photos: [],
    };
  }

  async scrape(url: string): Promise<ScrapedListing> {
    const html = await fetchUnlockedHtml(url, {
      country: 'AE',
      languages: ['en-AE', 'en'],
    });
    return usableListingOrThrow(html, DubizzleScraper.parseHtml, 'dubizzle');
  }
}

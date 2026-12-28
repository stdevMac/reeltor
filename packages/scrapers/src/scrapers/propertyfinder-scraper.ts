import type { ListingScraper, NormalizedListing, ScrapedListing } from './types';
import { extractNextData } from './next-data';
import { normalizeListing } from './normalize-listing';
import { pinPhotoHosts, PHOTO_CDN_DOMAINS } from './pin-photo-host';
import { fetchUnlockedHtml } from './web-unlocker';
import { usableListingOrThrow } from './challenge';
import { sqftToM2 } from '@reeltor/listings/markets';
import { urlHostInAllowlist } from './host-allowlist';

const PROPERTYFINDER_HOSTS = ['propertyfinder.ae'] as const;

function strip(s: string | undefined): string | undefined {
  if (!s) return undefined;
  return s.replace(/\s+/g, ' ').trim();
}

function asNumber(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const n = Number(s.replace(/[^\d]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export class PropertyfinderScraper implements ListingScraper {
  readonly source = 'propertyfinder';

  canHandle(url: string): boolean {
    return urlHostInAllowlist(url, PROPERTYFINDER_HOSTS);
  }

  static parseHtml(html: string): NormalizedListing {
    const fromJson = PropertyfinderScraper.parseFromJson(html);
    const listing = fromJson ?? PropertyfinderScraper.parseFromDom(html);
    listing.photos = pinPhotoHosts(listing.photos, PHOTO_CDN_DOMAINS.propertyfinder);
    return normalizeListing(listing);
  }

  private static parseFromJson(html: string): ScrapedListing | null {
    const data = extractNextData(html);
    if (!data) return null;

    const pageProps = data.props as Record<string, unknown> | undefined;
    const pageData = pageProps?.pageProps as Record<string, unknown> | undefined;
    const propertyResult = pageData?.propertyResult as Record<string, unknown> | undefined;
    const property = propertyResult?.property as Record<string, unknown> | undefined;
    const loc = property?.location as Record<string, unknown> | undefined;
    if (!property) return null;

    const priceObj = property.price as Record<string, unknown> | undefined;
    const priceWhole =
      typeof priceObj?.value === 'number' && priceObj.value > 0 ? priceObj.value : undefined;
    const priceCents = priceWhole != null ? Math.round(priceWhole * 100) : undefined;
    const currency =
      typeof priceObj?.currency === 'string' ? priceObj.currency : priceCents != null ? 'AED' : undefined;

    // Sale vs rent. price.period is the authoritative billing-cadence signal
    // ('sell' = one-time sale; a recurring unit like 'month'/'year' = rent), so
    // check it FIRST. offering_type ('Residential for Sale'/'…for Rent') is the
    // fallback when the period is absent/unknown.
    const period =
      typeof priceObj?.period === 'string' ? priceObj.period.toLowerCase() : '';
    const rentPeriod = (['month', 'week', 'year', 'day'] as const).find((unit) =>
      period.includes(unit === 'day' ? 'da' : unit),
    );
    const offeringType =
      typeof property.offering_type === 'string'
        ? property.offering_type.toLowerCase()
        : '';
    const operationType: ScrapedListing['operationType'] =
      period === 'sell'
        ? 'sale'
        : rentPeriod
          ? 'rent'
          : /rent|let/.test(offeringType)
            ? 'rent'
            : /sale|sell|buy/.test(offeringType)
              ? 'sale'
              : undefined;

    const sizeObj = property.size as Record<string, unknown> | undefined;
    const sizeVal = sizeObj?.value;
    const sizeUnit =
      typeof sizeObj?.unit === 'string' ? sizeObj.unit.toLowerCase() : undefined;
    const m2 =
      typeof sizeVal === 'number' && sizeVal > 0
        ? sizeUnit === 'sqft'
          ? sqftToM2(sizeVal)
          : Math.round(sizeVal * 100) / 100
        : undefined;

    const imagesObj = property.images as Record<string, unknown> | undefined;
    const imageList = Array.isArray(imagesObj?.property) ? imagesObj.property : [];
    const photos = imageList
      .map((img: unknown) => {
        const o = img as Record<string, unknown> | undefined;
        return typeof o?.full === 'string' ? o.full : null;
      })
      .filter((u): u is string => typeof u === 'string' && u.length > 0);

    const beds = asNumber(
      property.bedrooms != null ? String(property.bedrooms) : undefined,
    );
    const baths = asNumber(
      property.bathrooms != null ? String(property.bathrooms) : undefined,
    );

    return {
      source: 'propertyfinder',
      title: strip(
        property.title != null ? String(property.title) : undefined,
      ),
      address:
        strip(loc?.full_name != null ? String(loc.full_name) : undefined) ??
        'Unknown address',
      neighborhood: strip(loc?.path_name != null ? String(loc.path_name) : undefined),
      priceCents,
      currency,
      beds,
      baths,
      m2,
      operationType,
      pricePeriod: rentPeriod ?? (operationType === 'rent' ? 'year' : undefined),
      descriptionLong: strip(
        property.description != null ? String(property.description) : undefined,
      ),
      photos,
    };
  }

  private static parseFromDom(_html: string): ScrapedListing {
    return {
      source: 'propertyfinder',
      address: 'Unknown address',
      photos: [],
    };
  }

  async scrape(url: string): Promise<NormalizedListing> {
    const html = await fetchUnlockedHtml(url, {
      country: 'AE',
      languages: ['en-AE', 'en'],
    });
    return usableListingOrThrow(html, PropertyfinderScraper.parseHtml, 'propertyfinder');
  }
}

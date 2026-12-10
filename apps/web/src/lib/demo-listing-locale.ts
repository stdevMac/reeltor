/**
 * Overlay locale-specific demo catalogue copy onto public listing projections.
 * Structural facts (price, beds, media keys) stay on the DB row; marketing
 * strings (title/address/description/amenities) come from the catalogue so
 * en/pt-BR visitors never see Spanish seed leakage.
 */
import {
  CATALOGUE_AR,
  findDemoListingSeed,
  resolveDemoListingCopy,
  type MarketCatalogue,
} from '@reeltor/db';

export function applyDemoListingLocaleCopy<
  T extends {
    slug: string;
    addressFull?: string | null;
    addressPublicPart?: string | null;
    neighborhood?: string | null;
    descriptionLong?: string | null;
    amenities?: string[] | null;
  },
>(listing: T, locale: string, catalogue: MarketCatalogue = CATALOGUE_AR): T {
  const seed = findDemoListingSeed(catalogue, listing.slug);
  if (!seed) return listing;
  const resolved = resolveDemoListingCopy(seed, locale, catalogue.webLocale);
  return {
    ...listing,
    addressFull: resolved.addressFull,
    addressPublicPart: resolved.addressPublicPart,
    neighborhood: resolved.neighborhood,
    descriptionLong: resolved.descriptionLong,
    amenities: resolved.amenities,
  };
}

export function applyDemoListingsLocaleCopy<
  T extends {
    slug: string;
    addressFull?: string | null;
    addressPublicPart?: string | null;
    neighborhood?: string | null;
    descriptionLong?: string | null;
    amenities?: string[] | null;
  },
>(listings: T[], locale: string, catalogue: MarketCatalogue = CATALOGUE_AR): T[] {
  return listings.map((l) => applyDemoListingLocaleCopy(l, locale, catalogue));
}

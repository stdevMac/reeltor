import type { NormalizedListing } from './types';

export function isChallengePage(html: string): boolean {
  return /_cf_chl_opt/i.test(html) || /id="challenge-running"/i.test(html);
}

export function usableListingOrThrow(
  html: string,
  parse: (html: string) => NormalizedListing,
  source: string,
): NormalizedListing {
  const listing = parse(html);
  const hasAddress = !!listing.address && listing.address !== 'Unknown address';
  if (hasAddress || listing.photos.length > 0) return listing;
  if (isChallengePage(html)) {
    throw new Error(`${source}: blocked by an anti-bot challenge (no listing data returned)`);
  }
  throw new Error(`${source}: no listing data found on the page`);
}

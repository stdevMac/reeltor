import type { Listing } from '@reeltor/db';
import { publicListingTitle } from '@reeltor/listings/public-title';
import { listingLabel } from './listing-label';
import { publicFacts } from './public-facts';

// `metaAddress` is the public title the video was rendered with. Seeded and
// API-created videos have none, so both names fall back to the linked listing.

/** What the agent sees a video called. */
export function videoLabel(
  metaAddress: string | null | undefined,
  listing: Listing | null,
): string {
  return (
    (listing && listingLabel(listing)) ||
    metaAddress?.trim() ||
    ''
  );
}

/** What a shared video link says; it goes to buyers, so public facts only. */
export function videoShareAddress(
  metaAddress: string | null | undefined,
  listing: Listing | null,
  locale: string,
): string {
  // The text frozen in the video may name what the agent has hidden since.
  return listing
    ? publicListingTitle(publicFacts(listing), locale)
    : (metaAddress?.trim() ?? '');
}

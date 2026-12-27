import { publicListingTitle } from '@reeltor/listings/public-title';
import type { listings } from '@reeltor/db';
import type { ListingMeta } from '@reeltor/media/types';
import { publicFacts } from './public-facts';
import { buildOverlayArea, buildOverlayPrice } from './overlay-price';

type VideoListing = Pick<
  typeof listings.$inferSelect,
  | 'addressPublicPart'
  | 'neighborhood'
  | 'propertyType'
  | 'slug'
  | 'priceCents'
  | 'currency'
  | 'market'
  | 'beds'
  | 'baths'
  | 'm2'
  | 'fieldVisibility'
>;

/** What a listing video shows and says. */
export function listingVideoMeta(row: VideoListing): ListingMeta {
  const listing = publicFacts(row);
  return {
    address: publicListingTitle(listing),
    price: buildOverlayPrice(listing.priceCents, listing.currency, listing.market),
    beds: listing.beds ?? undefined,
    baths: listing.baths ?? undefined,
    ...buildOverlayArea(listing.m2, listing.market),
  };
}

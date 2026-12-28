import { publicListingTitle } from '@reeltor/listings/public-title';
import type { listings } from '@reeltor/db';
import type { ListingMeta } from '@reeltor/media/types';
import type { Lang } from '@reeltor/media/voiceover-i18n';
import { publicFacts } from './public-facts';
import { buildOverlayArea, buildOverlayPrice } from './overlay-price';

type VideoListing = Pick<
  typeof listings.$inferSelect,
  | 'addressPublicPart'
  | 'neighborhood'
  | 'propertyType'
  | 'slug'
  | 'operationType'
  | 'priceCents'
  | 'currency'
  | 'market'
  | 'beds'
  | 'baths'
  | 'm2'
  | 'fieldVisibility'
>;

/** What a listing video shows and says. */
export function listingVideoMeta(row: VideoListing, lang: Lang): ListingMeta {
  const listing = publicFacts(row);
  return {
    address: publicListingTitle(listing, lang),
    price: buildOverlayPrice(listing.priceCents, listing.currency, listing.market),
    operationType: listing.operationType ?? undefined,
    beds: listing.beds ?? undefined,
    baths: listing.baths ?? undefined,
    ...buildOverlayArea(listing.m2, listing.market),
  };
}

import type { IngestResult, ListingMeta } from '../types';

export async function ingestFromUpload(
  r2Keys: string[],
  override?: Partial<ListingMeta>,
): Promise<IngestResult> {
  const meta: ListingMeta = {
    address: override?.address?.trim() || 'Listed property',
    city: override?.city,
    country: override?.country,
    price: override?.price?.trim() || 'Price on request',
    currency: override?.currency,
    beds: override?.beds,
    baths: override?.baths,
    sqft: override?.sqft,
    sqm: override?.sqm,
    brokerage: override?.brokerage,
    agentName: override?.agentName,
  };
  return { photos: r2Keys, listingMeta: meta };
}

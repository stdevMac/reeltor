import type { ScrapedListing as StoredListing } from '@reeltor/storage-notify/types';

export type RentPeriod = 'month' | 'week' | 'day' | 'year';

export interface ScrapedListing extends StoredListing {
  /** What the price is paid for, as the page says it. Read and removed by `normalizeListing`. */
  pricePeriod?: RentPeriod;
}

declare const normalized: unique symbol;
/** A listing that went through `normalizeListing`; nothing else makes one. */
export type NormalizedListing = StoredListing & { readonly [normalized]: true };

export interface ListingScraper {
  readonly source: string;
  canHandle(url: string): boolean;
  scrape(url: string): Promise<NormalizedListing>;
}

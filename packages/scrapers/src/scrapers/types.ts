import type { ScrapedListing } from '@reeltor/storage-notify/types';

export type { ScrapedListing };

export interface ListingScraper {
  readonly source: string;
  canHandle(url: string): boolean;
  scrape(url: string): Promise<ScrapedListing>;
}

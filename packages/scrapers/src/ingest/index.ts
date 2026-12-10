import type { IngestResult, ListingMeta } from '@reeltor/storage-notify/types';

export interface IngestInput {
  inputType: 'url' | 'upload';
  sourceUrl?: string;
  uploadedPhotos?: string[];
  listingMetaOverride?: Partial<ListingMeta>;
}

function ingestFromUploadLocal(
  photos: string[],
  override?: Partial<ListingMeta>,
): IngestResult {
  const listingMeta: ListingMeta = {
    address: override?.address ?? 'Property',
    price: override?.price ?? '',
    ...override,
  };
  return { photos, listingMeta };
}

export async function ingest(input: IngestInput): Promise<IngestResult> {
  if (input.inputType !== 'upload') {
    throw new Error(`unsupported ingest inputType: ${input.inputType}`);
  }
  if (!input.uploadedPhotos?.length) {
    throw new Error('upload ingest requires uploadedPhotos');
  }
  return ingestFromUploadLocal(input.uploadedPhotos, input.listingMetaOverride);
}

export { ScraperRegistry } from '../scrapers/registry';

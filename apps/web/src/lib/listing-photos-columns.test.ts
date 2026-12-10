import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const columnsSrc = readFileSync(
  resolve(__dirname, 'listing-photos-columns.ts'),
  'utf8',
);

function publicColumnsBlock(): string {
  const match = columnsSrc.match(
    /export const publicListingPhotoColumns = \{([\s\S]*?)\};/,
  );
  expect(match, 'missing publicListingPhotoColumns').not.toBeNull();
  return match![1];
}

describe('publicListingPhotoColumns', () => {
  it('omits claim tokens, provider leases, and listingId', () => {
    const columns = publicColumnsBlock();
    expect(columns).not.toContain('classificationClaimToken');
    expect(columns).not.toContain('classificationProviderAttemptToken');
    expect(columns).not.toContain('classificationProviderResult');
    expect(columns).not.toContain('classificationGeneration');
    expect(columns).not.toContain('listingId');
  });

  it('selects media-manager fields', () => {
    const columns = publicColumnsBlock();
    for (const field of [
      'listingPhotos.id',
      'listingPhotos.r2Key',
      'listingPhotos.touchedUpR2Key',
      'listingPhotos.classificationStatus',
      'listingPhotos.classifiedAt',
    ]) {
      expect(columns).toContain(field);
    }
  });
});

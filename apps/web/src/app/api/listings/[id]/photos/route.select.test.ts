import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const route = readFileSync(resolve(__dirname, 'route.ts'), 'utf8');

describe('GET/POST /api/listings/:id/photos column select', () => {
  it('uses the shared media-manager column allowlist', () => {
    expect(route).toContain('.select(publicListingPhotoColumns)');
    expect(route).toContain('.returning(publicListingPhotoColumns)');
    expect(route).toContain('listing-photos-columns');
    expect(route).not.toMatch(/\.select\(\)\s*\n\s*\.from\(listingPhotos\)/);
    expect(route).not.toMatch(/\.returning\(\);/);
  });
});

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const route = readFileSync(resolve(__dirname, 'route.ts'), 'utf8');

describe('PATCH /api/listings/:id/photos/:photoId returning', () => {
  it('column-selects the media-manager bag and does not return the full row', () => {
    expect(route).toContain('.returning(publicListingPhotoColumns)');
    expect(route).toContain('listing-photos-columns');
    expect(route).not.toMatch(/\.returning\(\);/);
  });
});

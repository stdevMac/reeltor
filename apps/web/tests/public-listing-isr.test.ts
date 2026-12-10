import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('public /u listing ISR', () => {
  const listingPage = readFileSync(
    resolve(
      __dirname,
      '../src/app/[locale]/u/[slug]/listings/[listingSlug]/page.tsx',
    ),
    'utf8',
  );

  it('revalidates under the R2 presign TTL and never imports auth()', () => {
    expect(listingPage).toMatch(/export const revalidate = 1800/);
    expect(listingPage).not.toMatch(/from ['"]@\/auth['"]/);
    expect(listingPage).toContain('sessionUserId: null');
  });
});

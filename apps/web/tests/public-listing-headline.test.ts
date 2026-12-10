import { describe, expect, it } from 'vitest';
import { publicListingHeadline } from '../src/lib/public-listing-headline';

describe('publicListingHeadline', () => {
  it('joins agent-authored disposition and neighborhood with a language-neutral separator', () => {
    expect(
      publicListingHeadline({
        disposition: '2 ambientes',
        neighborhood: 'Puerto Madero',
        fallbackTitle: 'Apartment in Puerto Madero',
      }),
    ).toBe('2 ambientes · Puerto Madero');
  });

  it('does not append an empty connector when only disposition exists', () => {
    expect(
      publicListingHeadline({
        disposition: 'Loft luminoso',
        neighborhood: null,
        fallbackTitle: 'Palermo Soho',
      }),
    ).toBe('Loft luminoso · Palermo Soho');
  });

  it('falls back to the safe public title when no disposition exists', () => {
    expect(
      publicListingHeadline({
        disposition: null,
        neighborhood: 'Recoleta',
        fallbackTitle: 'Apartment in Recoleta',
      }),
    ).toBe('Apartment in Recoleta');
  });
});

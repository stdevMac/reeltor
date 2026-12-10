import { describe, expect, it } from 'vitest';
import { publicListingTitle } from './public-title';

describe('publicListingTitle', () => {
  it('prefers the public address', () =>
    expect(
      publicListingTitle({
        addressPublicPart: 'Av. del Libertador 500',
        neighborhood: 'Recoleta',
        propertyType: 'apartment',
        slug: 'x',
      } as never),
    ).toBe('Av. del Libertador 500'));

  it('falls back to propertyType in neighborhood, never the private full address', () =>
    expect(
      publicListingTitle({
        addressPublicPart: null,
        addressFull: 'Villaflor Azucena 300',
        neighborhood: 'Puerto Madero',
        propertyType: 'apartment',
        slug: 'puerto-madero',
      } as never),
    ).toBe('Apartment in Puerto Madero'));

  it('falls back to neighborhood alone when no propertyType', () =>
    expect(
      publicListingTitle({
        addressPublicPart: null,
        neighborhood: 'Palermo',
        propertyType: null,
        slug: 'palermo-apt',
      } as never),
    ).toBe('Palermo'));

  it('last resort prettifies the slug, not the raw slug', () =>
    expect(
      publicListingTitle({
        addressPublicPart: null,
        neighborhood: null,
        propertyType: null,
        slug: 'puerto-madero',
      } as never),
    ).toBe('Puerto Madero'));

  it('trims whitespace from addressPublicPart', () =>
    expect(
      publicListingTitle({
        addressPublicPart: '  Av. Corrientes 1234  ',
        neighborhood: 'CABA',
        propertyType: 'apartment',
        slug: 'corrientes',
      } as never),
    ).toBe('Av. Corrientes 1234'));

  it('handles unknown propertyType gracefully', () =>
    expect(
      publicListingTitle({
        addressPublicPart: null,
        neighborhood: 'Barracas',
        propertyType: 'loft',
        slug: 'loft-barracas',
      } as never),
    ).toBe('loft in Barracas'));
});

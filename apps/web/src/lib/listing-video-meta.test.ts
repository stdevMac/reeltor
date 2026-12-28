import { describe, expect, it } from 'vitest';
import { listingVideoMeta } from './listing-video-meta';

const listing = {
  addressPublicPart: 'Zilker, Austin',
  neighborhood: 'Zilker',
  propertyType: 'house' as const,
  operationType: 'rent' as const,
  slug: 'zilker',
  priceCents: 74_500_000,
  currency: 'USD',
  market: 'US' as const,
  beds: 3,
  baths: 2,
  m2: 153,
  fieldVisibility: {},
} as Parameters<typeof listingVideoMeta>[0];

describe('listingVideoMeta', () => {
  it('uses the market price format and area unit', () => {
    expect(listingVideoMeta(listing, 'en')).toEqual({
      address: 'Zilker, Austin',
      price: 'USD 745,000',
      operationType: 'rent',
      beds: 3,
      baths: 2,
      sqft: 1647,
    });
  });

  it('leaves out every field the agent marked private', () => {
    const meta = listingVideoMeta({
      ...listing,
      fieldVisibility: {
        priceCents: 'private',
        addressPublicPart: 'private',
        neighborhood: 'private',
        m2: 'private',
        operationType: 'private',
      },
    }, 'en');
    expect(meta.price).toBe('');
    expect(meta.address).not.toMatch(/zilker, austin/i);
    expect(meta).not.toHaveProperty('sqft');
    expect(meta.operationType).toBeUndefined();
  });

  it('names a listing without a public address in the language of the video', () => {
    const place = { ...listing, addressPublicPart: null, propertyType: 'apartment' as const };
    expect(listingVideoMeta(place, 'es').address).toBe('Departamento en Zilker');
    expect(listingVideoMeta(place, 'pt').address).toBe('Apartamento em Zilker');
    expect(listingVideoMeta(place, 'en').address).toBe('Apartment in Zilker');
  });
});

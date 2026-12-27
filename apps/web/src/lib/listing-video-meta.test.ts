import { describe, expect, it } from 'vitest';
import { listingVideoMeta } from './listing-video-meta';

const listing = {
  addressPublicPart: 'Zilker, Austin',
  neighborhood: 'Zilker',
  propertyType: 'house' as const,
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
    expect(listingVideoMeta(listing)).toEqual({
      address: 'Zilker, Austin',
      price: 'USD 745,000',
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
      },
    });
    expect(meta.price).toBe('');
    expect(meta.address).not.toMatch(/zilker, austin/i);
    expect(meta).not.toHaveProperty('sqft');
  });
});

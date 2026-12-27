import { describe, expect, it, vi, beforeEach } from 'vitest';

const listPublicListingsMock = vi.hoisted(() => vi.fn());
const getListingPhotoSummariesMock = vi.hoisted(() => vi.fn());

vi.mock('@reeltor/listings', async () => {
  const actual = await vi.importActual<typeof import('@reeltor/listings')>(
    '@reeltor/listings',
  );
  return {
    ...actual,
    listPublicListings: listPublicListingsMock,
    getListingPhotoSummaries: getListingPhotoSummariesMock,
  };
});

import {
  buildTelegramDeepLink,
  loadOtherActiveListings,
  resolveIsAiVideoFromMeta,
} from './public-page-loaders';

describe('public-page-loaders helpers', () => {
  beforeEach(() => {
    listPublicListingsMock.mockReset();
    getListingPhotoSummariesMock.mockReset();
  });

  it('resolveIsAiVideoFromMeta checks listingMeta.videoEngine before instance fallback', () => {
    expect(
      resolveIsAiVideoFromMeta({ listingMeta: { videoEngine: 'veo' } }, 'slideshow'),
    ).toBe(true);
    expect(
      resolveIsAiVideoFromMeta({ listingMeta: { videoEngine: 'fal' } }, 'slideshow'),
    ).toBe(true);
    expect(
      resolveIsAiVideoFromMeta({ listingMeta: { videoEngine: 'slideshow' } }, 'google_veo'),
    ).toBe(false);
    expect(resolveIsAiVideoFromMeta(null, 'slideshow')).toBe(false);
    expect(resolveIsAiVideoFromMeta(null, 'google_veo')).toBe(true);
  });

  it('buildTelegramDeepLink formats clean t.me deep links with sanitized start param', () => {
    expect(buildTelegramDeepLink('MyAgencyBot')).toBe('https://t.me/MyAgencyBot');
    expect(buildTelegramDeepLink('MyAgencyBot', 'palermo-loft-1')).toBe(
      'https://t.me/MyAgencyBot?start=palermo-loft-1',
    );
  });

  it('loadOtherActiveListings excludes current + non-active listings and caps at 3', async () => {
    listPublicListingsMock.mockResolvedValue([
      {
        id: 'current-1',
        slug: 'current',
        publicSlug: 'pub-current',
        status: 'active',
        addressPublicPart: 'Current St',
        neighborhood: null,
        propertyType: 'apartment',
        priceCents: 100,
        currency: 'USD',
        operationType: 'sale',
        beds: 2,
        baths: 1,
        m2: 60,
        market: 'AR',
      },
      {
        id: 'sold-1',
        slug: 'sold',
        publicSlug: 'pub-sold',
        status: 'sold',
        addressPublicPart: 'Sold St',
        neighborhood: null,
        propertyType: 'apartment',
        priceCents: 200,
        currency: 'USD',
        operationType: 'sale',
        beds: 2,
        baths: 1,
        m2: 60,
        market: 'AR',
      },
      ...['a', 'b', 'c', 'd'].map((suffix, i) => ({
        id: `other-${suffix}`,
        slug: `slug-${suffix}`,
        publicSlug: `pub-${suffix}`,
        status: 'active',
        addressPublicPart: `Listing ${suffix}`,
        neighborhood: null,
        propertyType: 'apartment',
        priceCents: (i + 1) * 100_000,
        currency: 'USD',
        operationType: 'sale',
        beds: 2,
        baths: 1,
        m2: 75,
        market: 'AR',
      })),
    ]);
    getListingPhotoSummariesMock.mockResolvedValue({
      'other-a': { r2Key: 'k/a.jpg', photoCount: 3 },
    });

    const res = await loadOtherActiveListings({
      agentSlug: 'jane',
      excludeListingId: 'current-1',
      limit: 3,
      agentMarket: 'AR',
    });

    expect(res).toHaveLength(3);
    expect(res.map((r) => r.id)).toEqual(['other-a', 'other-b', 'other-c']);
    expect(res[0]?.thumbUrl).toContain('other-a');
    expect(res[1]?.thumbUrl).toBeNull();
  });
});

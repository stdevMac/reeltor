import { describe, expect, it, vi } from 'vitest';

// Track 08 — OG image route segments render without throwing for both
// the agent profile and the listing detail page, and for the empty /
// missing-data fallback. These tests stub the data-access surface (db
// helpers + R2 presign) so the test pool doesn't need credentials.
//
// We do NOT exercise the satori font/raster pipeline end-to-end here —
// next/og spins up a wasm bundle that adds ~1s per render to the cold
// test pool and isn't relevant to the JSX correctness we care about.
// Instead we assert the route's default export returns an instance of
// next/og's ImageResponse (which extends Response) with content-type
// image/png and the expected 1200×630 surface size.

const mockGetPublicAgentProfile = vi.fn();
const mockGetListingPublicBySlug = vi.fn();
const mockListPublicListingPhotos = vi.fn();
const mockPresignDownload = vi.fn();

vi.mock('@reeltor/listings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@reeltor/listings')>();
  return {
    ...actual,
    getPublicAgentProfile: (slug: string) => mockGetPublicAgentProfile(slug),
    getListingPublicBySlug: (slug: string, listingSlug: string) =>
      mockGetListingPublicBySlug(slug, listingSlug),
    listPublicListingPhotos: (slug: string, listingSlug: string) =>
      mockListPublicListingPhotos(slug, listingSlug),
  };
});

vi.mock('@reeltor/storage-notify/r2', () => ({
  presignDownload: (key: string, ttl?: number) =>
    mockPresignDownload(key, ttl),
}));

describe('OG image route segments (Track 08)', () => {
  it('agent profile OG renders a 1200x630 png ImageResponse for a fixture', async () => {
    mockGetPublicAgentProfile.mockResolvedValueOnce({
      userId: 'u_1',
      slug: 'jane',
      displayName: 'Jane Doe',
      bio: 'Selling Palermo since 2017.',
      specialty: 'Luxury',
      city: 'Buenos Aires',
      avatarR2Key: 'avatars/jane.jpg',
      voiceSampleR2Key: null,
      languages: ['es', 'en'],
    });
    mockPresignDownload.mockResolvedValueOnce(
      'https://r2.example.com/avatars/jane.jpg?sig=abc',
    );

    const mod = await import(
      '../src/app/[locale]/u/[slug]/opengraph-image'
    );
    const res = await mod.default({ params: Promise.resolve({ locale: 'en', slug: 'jane' }) });

    expect(res).toBeInstanceOf(Response);
    expect(res.headers.get('content-type')).toMatch(/image\/png/);
    expect(mod.size).toEqual({ width: 1200, height: 630 });
    expect(mod.contentType).toBe('image/png');
  });

  it('agent profile OG falls back to the brand card when the agent does not exist', async () => {
    mockGetPublicAgentProfile.mockResolvedValueOnce(null);

    const mod = await import(
      '../src/app/[locale]/u/[slug]/opengraph-image'
    );
    const res = await mod.default({
      params: Promise.resolve({ locale: 'en', slug: 'does-not-exist' }),
    });

    expect(res).toBeInstanceOf(Response);
    expect(res.headers.get('content-type')).toMatch(/image\/png/);
  });

  it('listing OG renders the hero-photo card for a fixture listing', async () => {
    mockGetPublicAgentProfile.mockResolvedValueOnce({
      userId: 'u_1',
      slug: 'jane',
      displayName: 'Jane Doe',
      bio: null,
      specialty: 'Luxury',
      city: 'Buenos Aires',
      avatarR2Key: null,
      voiceSampleR2Key: null,
      languages: [],
    });
    mockGetListingPublicBySlug.mockResolvedValueOnce({
      id: 'l_1',
      slug: 'sunny-corner-loft',
      addressPublicPart: 'Sunny corner loft in Palermo',
      addressFull: null,
      priceCents: 32_000_000,
      currency: 'ARS',
      beds: 2,
      baths: 1,
      m2: 75,
      status: 'active',
      descriptionLong: 'Bright corner unit with views.',
    });
    mockListPublicListingPhotos.mockResolvedValueOnce([
      { id: 'p_1', r2Key: 'photos/p1.jpg', caption: null },
    ]);
    mockPresignDownload.mockResolvedValueOnce(
      'https://r2.example.com/photos/p1.jpg?sig=xyz',
    );

    const mod = await import(
      '../src/app/[locale]/u/[slug]/listings/[listingSlug]/opengraph-image'
    );
    const res = await mod.default({
      params: Promise.resolve({ locale: 'en', slug: 'jane', listingSlug: 'sunny-corner-loft' }),
    });

    expect(res).toBeInstanceOf(Response);
    expect(res.headers.get('content-type')).toMatch(/image\/png/);
    expect(mod.size).toEqual({ width: 1200, height: 630 });
  });

  it('listing OG falls back to the brand card when no public photos are uploaded', async () => {
    mockGetPublicAgentProfile.mockResolvedValueOnce({
      userId: 'u_1',
      slug: 'jane',
      displayName: 'Jane Doe',
      bio: null,
      specialty: null,
      city: null,
      avatarR2Key: null,
      voiceSampleR2Key: null,
      languages: [],
    });
    mockGetListingPublicBySlug.mockResolvedValueOnce({
      id: 'l_2',
      slug: 'no-photos-yet',
      addressPublicPart: 'Listing without photos',
      addressFull: null,
      priceCents: null,
      currency: 'USD',
      beds: null,
      baths: null,
      m2: null,
      status: 'active',
      descriptionLong: null,
    });
    mockListPublicListingPhotos.mockResolvedValueOnce([]);

    const mod = await import(
      '../src/app/[locale]/u/[slug]/listings/[listingSlug]/opengraph-image'
    );
    const res = await mod.default({
      params: Promise.resolve({
        locale: 'en',
        slug: 'jane',
        listingSlug: 'no-photos-yet',
      }),
    });

    expect(res).toBeInstanceOf(Response);
    expect(res.headers.get('content-type')).toMatch(/image\/png/);
  });
});

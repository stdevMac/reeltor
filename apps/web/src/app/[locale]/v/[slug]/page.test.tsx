import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('notFound() called');
  },
}));

vi.mock('next-intl/server', () => ({
  setRequestLocale: vi.fn(),
  getTranslations: async ({ namespace }: { namespace?: string } = {}) => {
    return (key: string, vars?: Record<string, unknown>) => {
      if (key === 'footer.rights') return `© ${vars?.year ?? 'year'} Realtor`;
      if (key === 'field.beds') return 'Beds';
      if (key === 'field.baths') return 'Baths';
      return namespace ? `${namespace}.${key}` : key;
    };
  },
}));

vi.mock('@reeltor/listings', () => ({
  getPublicVideoBySlug: async (_slug: string, locale?: string) => ({
    masterR2Key: null,
    streamableUrl: 'https://cdn.example.com/video.mp4',
    avatarR2Key: null,
    createdAt: new Date('2026-06-29T12:00:00.000Z'),
    viewCount: 7,
    listing: {
      address: locale === 'es-AR' ? 'Departamento en Tribeca' : 'Greenwich St, Tribeca',
      price: '',
      beds: 3,
      baths: 2,
      sqm: 245,
      priceCents: 489_500_000,
      currency: 'USD',
      operationType: 'sale',
      publicSlug: 'greenwich-public',
      market: 'US',
      agentMarket: 'US',
    },
    agent: {
      displayName: 'Emily Chen',
      brandName: 'Chen Residential',
      phone: '+12125550178',
      palette: null,
      agentSlug: 'emily-chen-nyc',
    },
  }),
  getListingByPublicSlug: async () => null,
  listPublicListingPhotosById: async () => [],
  getMarketProfile: () => ({ areaUnit: 'sqft' }),
  resolveMarket: () => 'US',
  computePricePerArea: () => 185_600,
}));

vi.mock('@reeltor/storage-notify/r2', () => ({
  publicDownload: async () => 'https://cdn.example.com/asset.jpg',
}));

vi.mock('@/lib/format-price', () => ({
  formatPrice: (cents: number) =>
    cents === 489_500_000 ? 'USD 4,895,000' : 'USD 1,856',
}));

vi.mock('@/lib/format-area', () => ({
  formatAreaUnit: () => '2,637 ft\u00b2',
}));

vi.mock('@/lib/public-url', () => ({
  buildLocaleAlternates: () => ({}),
  publicHostName: () => 'example.com',
  publicOrigin: () => 'https://example.com',
}));

vi.mock('@/lib/seo-og', () => ({
  buildPublicOpenGraph: () => ({}),
  PUBLIC_ROBOTS: {},
}));

import PublicVideoPage from './page';

describe('PublicVideoPage', () => {
  it('separates the listing price from the price-per-area text', async () => {
    const element = await PublicVideoPage({
      params: Promise.resolve({ locale: 'en', slug: 'video-slug' }),
    });

    const html = renderToStaticMarkup(element);
    const text = html.replace(/<[^>]*>/g, '');

    expect(text).toContain('USD 4,895,000 USD 1,856 /ft\u00b2');
    expect(text).not.toContain('USD 4,895,000USD 1,856');
  });

  it('asks for the title in the language of the page', async () => {
    const html = renderToStaticMarkup(
      await PublicVideoPage({
        params: Promise.resolve({ locale: 'es-AR', slug: 'video-slug' }),
      }),
    );
    expect(html).toContain('Departamento en Tribeca');
  });

  it('opens WhatsApp CTAs in a new tab and uses the listing WhatsApp green', async () => {
    const element = await PublicVideoPage({
      params: Promise.resolve({ locale: 'en', slug: 'video-slug' }),
    });

    const html = renderToStaticMarkup(element);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener"');
    expect(html).toContain('bg-[#15803d]');
    expect(html).toContain('wa.me');
  });
});

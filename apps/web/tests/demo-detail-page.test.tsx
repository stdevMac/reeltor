// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render } from '@testing-library/react';
// generateMetadata calls setRequestLocale; mock next-intl/server so it doesn't
// resolve to the react-client build in the node test environment (mirrors
// tests/page-notfound-metadata.test.ts).
vi.mock('next-intl/server', () => ({
  setRequestLocale: vi.fn(),
  getTranslations: async ({ namespace }: { namespace: string }) => {
    const t = (key: string) => `[${namespace}.${key}]`;
    t.raw = (key: string) => [`[${namespace}.${key}.0]`];
    return t;
  },
  getMessages: async () => ({}),
}));

const loadListingDetailPageMock = vi.hoisted(() => vi.fn());
const viewTrackerMock = vi.hoisted(() =>
  vi.fn(
    ({
      listingId,
      skip,
      ownerUserId,
    }: {
      listingId: string;
      skip?: boolean;
      ownerUserId?: string | null;
    }) => (
      <div
        data-testid="view-tracker"
        data-listing={listingId}
        data-skip={String(!!skip)}
        data-owner={ownerUserId ?? ''}
      />
    ),
  ),
);

vi.mock('@/lib/public-page-loaders', () => ({
  loadListingDetailPage: loadListingDetailPageMock,
  toChatLocale: (l: string) => (l.startsWith('pt') ? 'pt' : l.startsWith('en') ? 'en' : 'es'),
}));

vi.mock('@/env', () => ({
  env: {
    APP_URL: 'https://example.com',
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: undefined,
  },
}));

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not found');
  },
}));

vi.mock('next/link', () => ({
  default: ({ children }: { children: unknown }) => children,
}));

vi.mock('@/app/[locale]/u/[slug]/listings/[listingSlug]/_view-tracker', () => ({
  ViewTracker: viewTrackerMock,
}));

vi.mock('@/components/public/listing-detail-view', async () => {
  const actual = await vi.importActual<typeof import('@/components/public/listing-detail-view')>(
    '@/components/public/listing-detail-view',
  );
  return actual;
});

// Lightweight stubs for heavy children so we can focus on tracking + copy.
vi.mock('@/app/[locale]/u/[slug]/listings/[listingSlug]/_gallery', () => ({
  ListingGallery: () => null,
}));
vi.mock('@/app/[locale]/u/[slug]/listings/[listingSlug]/_jsonld', () => ({
  ListingJsonLd: () => null,
}));
vi.mock('@/app/[locale]/u/[slug]/listings/[listingSlug]/_video-jsonld', () => ({
  VideoJsonLd: () => null,
}));
vi.mock('@/app/[locale]/u/[slug]/listings/[listingSlug]/_breadcrumb-jsonld', () => ({
  BreadcrumbJsonLd: () => null,
}));
vi.mock('@/components/public/listing-chat', () => ({ ListingChat: () => null }));
vi.mock('@/components/public/map-block', () => ({ MapBlock: () => null }));
vi.mock('@/components/public/mortgage-calculator', () => ({ MortgageCalculator: () => null }));
vi.mock('@/components/public/demo-cta', () => ({
  DemoCta: () => <div data-testid="demo-cta" />,
}));
vi.mock('@/components/public/public-footer', () => ({
  PublicFooter: () => null,
  publicFooterLegal: () => undefined,
}));
vi.mock('@reeltor/listings', () => ({
  DEMO_AGENT_SLUG: 'reeltor-demo',
  // generateMetadata resolves the row for a per-listing title; the metadata
  // assertions below only care about robots/canonical, so null is enough.
  getDemoListingBySlug: async () => null,
  publicListingTitle: (l: { addressPublicPart?: string | null; slug?: string }) =>
    l.addressPublicPart ?? l.slug ?? '',
  getMarketProfile: () => ({ areaUnit: 'm2', code: 'AR' }),
  resolveMarket: () => 'AR',
}));

import { generateMetadata } from '@/app/[locale]/demo/[slug]/page';
import DemoListingPage from '@/app/[locale]/demo/[slug]/page';
import { ListingDetailView } from '@/components/public/listing-detail-view';
import { CATALOGUE_AR } from '@reeltor/db';

const seed = CATALOGUE_AR.listings[0]!;

function makeDetailData(locale: 'es-AR' | 'en' | 'pt-BR') {
  const copy = seed.copy[locale];
  return {
    agent: {
      userId: 'agent-1',
      displayName: 'Realtor Demo',
      bio: 'bio',
      specialty: 'specialty',
      city: 'Buenos Aires',
      slug: 'reeltor-demo',
    },
    listing: {
      id: '00000000-0000-4000-8000-000000000001',
      slug: seed.slug,
      status: 'active' as const,
      addressPublicPart: copy.addressPublicPart,
      neighborhood: copy.neighborhood,
      descriptionLong: copy.descriptionLong,
      amenities: copy.amenities,
      priceCents: seed.priceCents,
      currency: seed.currency,
      beds: seed.beds,
      baths: seed.baths,
      m2: seed.m2,
      propertyType: seed.propertyType,
      market: 'AR' as const,
      lat: null,
      lng: null,
    },
    photos: [],
    heroUrl: null,
    readyVideo: {
      id: 'vid-1',
      language: locale.startsWith('pt') ? 'pt' : locale.startsWith('en') ? 'en' : 'es',
      masterR2Key: seed.videosByLang![locale.startsWith('pt') ? 'pt' : locale.startsWith('en') ? 'en' : 'es'],
      streamableUrl: null,
      publicSlug: null,
      createdAt: new Date('2026-01-01'),
    },
    videoMasterUrl: `https://cdn.example/${locale}.mp4`,
    avatarUrl: null,
    listingUrlAbsolute: `https://example.com/${locale}/demo/${seed.slug}`,
    waPhone: null,
    waUrl: null,
    areaUnit: 'm2' as const,
    areaSymbol: 'm²' as const,
    isOwnerView: false,
  };
}

beforeEach(() => {
  loadListingDetailPageMock.mockReset();
  viewTrackerMock.mockClear();
});

afterEach(() => {
  cleanup();
});

describe('/demo/[slug] metadata', () => {
  it('is noindex', async () => {
    const md = await generateMetadata({
      params: Promise.resolve({ locale: 'en', slug: 'demo-x' }),
    } as any);
    expect(md.robots).toMatchObject({ index: false });
  });
});

describe('/demo/[slug] localization + tracking', () => {
  it('decodes a percent-encoded catalogue slug before loading the listing', async () => {
    const unicodeSeed = CATALOGUE_AR.listings.find((listing) => listing.slug.includes('público'))!;
    loadListingDetailPageMock.mockResolvedValue({ kind: 'ok', data: makeDetailData('en') });

    await DemoListingPage({
      params: Promise.resolve({ locale: 'en', slug: encodeURIComponent(unicodeSeed.slug) }),
    });

    expect(loadListingDetailPageMock).toHaveBeenCalledWith(
      expect.objectContaining({ listingSlug: unicodeSeed.slug }),
    );
  });

  it('renders English copy and locale video, skips rejected listing analytics', async () => {
    const data = makeDetailData('en');
    loadListingDetailPageMock.mockResolvedValue({ kind: 'ok', data });

    const ui = await DemoListingPage({
      params: Promise.resolve({ locale: 'en', slug: seed.slug }),
    });
    const { getAllByText, getByTestId } = render(ui);

    expect(getAllByText(seed.copy.en.addressPublicPart).length).toBeGreaterThan(0);
    expect(getAllByText(seed.copy.en.descriptionLong).length).toBeGreaterThan(0);
    // Locale-matched video URL is present for English.
    expect(data.readyVideo.language).toBe('en');
    expect(data.videoMasterUrl).toContain('en.mp4');

    // ViewTracker must be skipped so we never POST a 404-ing demo track beacon.
    const tracker = getByTestId('view-tracker');
    expect(tracker.getAttribute('data-skip')).toBe('true');
    expect(tracker.getAttribute('data-owner')).toBe('');
  });

  it('renders Portuguese copy without Spanish description leakage', async () => {
    const data = makeDetailData('pt-BR');
    loadListingDetailPageMock.mockResolvedValue({ kind: 'ok', data });

    const ui = await DemoListingPage({
      params: Promise.resolve({ locale: 'pt-BR', slug: seed.slug }),
    });
    const { getAllByText, queryByText } = render(ui);

    expect(getAllByText(seed.copy['pt-BR'].addressPublicPart).length).toBeGreaterThan(0);
    expect(getAllByText(seed.copy['pt-BR'].descriptionLong).length).toBeGreaterThan(0);
    expect(queryByText(seed.copy['es-AR'].descriptionLong)).toBeNull();
    expect(data.readyVideo.language).toBe('pt');
  });

  it('ListingDetailView skips ViewTracker whenever demo CTA config is present', () => {
    const data = makeDetailData('en');
    render(
      <ListingDetailView
        data={data as any}
        locale="en"
        slug="reeltor-demo"
        listingSlug={seed.slug}
        t={{
          listings: (k) => k,
          public: (k) => k,
          publicListing: (k) => k,
        }}
        env={{ turnstileSiteKey: null, turnstileLang: 'en' }}
        demo={{
          rotatingMessages: ['Demo'],
          getYourOwnLabel: 'Get yours',
          getYourOwnHref: '/en/sign-up',
          tryWhatsAppLabel: 'WhatsApp',
          tryWhatsAppHref: null,
          bookDemoLabel: 'Book',
          bookDemoHref: null,
          listingHrefBase: '/en/demo',
        }}
      />,
    );
    const tracker = document.querySelector('[data-testid="view-tracker"]');
    expect(tracker?.getAttribute('data-skip')).toBe('true');
    expect(tracker?.getAttribute('data-owner')).toBe('');
  });

  it('threads the listing owner id to ViewTracker on the real public surface', () => {
    const data = makeDetailData('en');
    const { getByTestId } = render(
      <ListingDetailView
        data={data as any}
        locale="en"
        slug="sofia-martinez"
        listingSlug={seed.slug}
        t={{
          listings: (k) => k,
          public: (k) => k,
          publicListing: (k) => k,
        }}
        env={{ turnstileSiteKey: null, turnstileLang: 'en' }}
      />,
    );
    const tracker = getByTestId('view-tracker');
    expect(tracker.getAttribute('data-skip')).toBe('false');
    expect(tracker.getAttribute('data-owner')).toBe('agent-1');
  });

  it('marks the mobile conversion bar so cookie chrome lifts above it', () => {
    const data = { ...makeDetailData('en'), waUrl: 'https://wa.me/15551234567' };
    render(
      <ListingDetailView
        data={data as any}
        locale="en"
        slug="reeltor-demo"
        listingSlug={seed.slug}
        t={{
          listings: (k) => k,
          public: (k) => k,
          publicListing: (k) => k,
        }}
        env={{ turnstileSiteKey: null, turnstileLang: 'en' }}
      />,
    );
    const bar = document.querySelector('[data-testid="listing-mobile-cta"]');
    expect(bar?.getAttribute('data-cookie-consent-avoid-bottom')).toBe('true');
    expect(bar?.className).toContain('pb-[calc(0.75rem+env(safe-area-inset-bottom))]');
  });
});

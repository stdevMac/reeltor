/**
 * Tests that not-found branches in public-page generateMetadata return noindex.
 *
 * Uses isolated module mocking (vi.doMock + dynamic import) per test so each
 * page loads fresh with its own mock. No Postgres needed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ── Stable mocks applied at module level ────────────────────────────────────

vi.mock('@/env', () => ({
  env: {
    APP_URL: 'https://example.com',
    NEXT_PUBLIC_CUSTOM_BOOKING_URL: undefined,
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: undefined,
    NEXT_PUBLIC_PRICE_SOLO_MONTHLY: 'price_solo_monthly_placeholder',
    NEXT_PUBLIC_PRICE_SOLO_ANNUAL: 'price_solo_annual_placeholder',
    NEXT_PUBLIC_PRICE_PRO_MONTHLY: 'price_pro_monthly_placeholder',
    NEXT_PUBLIC_PRICE_PRO_ANNUAL: 'price_pro_annual_placeholder',
  },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), forward: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
  notFound: () => { throw new Error('not found'); },
  redirect: () => { throw new Error('redirect'); },
  permanentRedirect: () => { throw new Error('permanent redirect'); },
}));

vi.mock('next/link', () => ({
  default: ({ children }: { children: unknown }) => children,
}));

vi.mock('next-intl/server', () => ({
  setRequestLocale: vi.fn(),
  getTranslations: async ({ namespace }: { namespace: string }) => {
    return (key: string) => `[${namespace}.${key}]`;
  },
  getMessages: async () => ({}),
}));

vi.mock('@/auth', () => ({ auth: async () => null }));

vi.mock('@reeltor/db', () => ({
  db: {
    // Chain supports both .select().from().where().limit() and shorter paths.
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [],
        }),
      }),
    }),
  },
  agentProfile: { userId: 'userId', personalWhatsappE164: 'personalWhatsappE164' },
  listings: {},
  listingPhotos: {
    listingId: 'listingId',
    isPublic: 'isPublic',
    orderIndex: 'orderIndex',
    r2Key: 'r2Key',
    touchedUpR2Key: 'touchedUpR2Key',
  },
  users: { email: { name: 'email' } },
  whatsappSessions: { workJid: 'workJid', userId: 'userId' },
}));

vi.mock('drizzle-orm', () => ({
  eq: () => ({}),
  and: () => ({}),
  or: () => ({}),
  desc: () => ({}),
  asc: () => ({}),
  sql: Object.assign((..._args: unknown[]) => ({}), { raw: () => ({}) }),
}));

vi.mock('@reeltor/storage-notify/r2', () => ({
  publicDownload: async () => 'https://cdn.example.com/photo.jpg',
}));

vi.mock('@/lib/wa-deep-link', () => ({ buildWaUrl: () => 'https://wa.me/test' }));
vi.mock('@/lib/format-price', () => ({ formatPrice: () => '$1,000' }));
vi.mock('@/lib/format-area', () => ({ formatAreaUnit: () => '50 m²', M2_TO_SQFT: 10.764 }));
vi.mock('@/lib/initials', () => ({ initials: () => 'AB' }));
vi.mock('@/lib/language-name', () => ({ languageName: () => 'English' }));

// Stub heavy client components that fail in Node.
vi.mock('../src/app/[locale]/p/[slug]/_view-tracker', () => ({ ViewTracker: () => null }));
vi.mock('../src/app/[locale]/p/[slug]/_video-hero', () => ({ VideoHero: () => null }));
vi.mock('../src/app/[locale]/p/[slug]/_photo-gallery', () => ({ PhotoGallery: () => null }));
vi.mock('../src/app/[locale]/p/[slug]/_photo-hero', () => ({ PhotoHero: () => null }));
vi.mock('../src/app/[locale]/p/[slug]/_event-beacons', () => ({ ShareListingWithBeacon: () => null }));
vi.mock('../src/app/[locale]/u/[slug]/listings/[listingSlug]/_jsonld', () => ({ ListingJsonLd: () => null }));
vi.mock('../src/app/[locale]/u/[slug]/listings/[listingSlug]/_video-jsonld', () => ({ VideoJsonLd: () => null }));
vi.mock('../src/app/[locale]/u/[slug]/listings/[listingSlug]/_breadcrumb-jsonld', () => ({ BreadcrumbJsonLd: () => null }));
vi.mock('../src/app/[locale]/u/[slug]/listings/[listingSlug]/_gallery', () => ({ ListingGallery: () => null }));
vi.mock('../src/app/[locale]/u/[slug]/listings/[listingSlug]/_view-tracker', () => ({ ViewTracker: () => null }));
vi.mock('../src/app/[locale]/u/[slug]/_jsonld', () => ({ AgentJsonLd: () => null }));
vi.mock('../src/app/[locale]/_components/status-badge', () => ({ StatusBadge: () => null }));
vi.mock('../src/app/[locale]/v/[slug]/_components/track-page-view', () => ({ TrackPageView: () => null }));
vi.mock('../src/app/[locale]/v/[slug]/_components/video-player-v', () => ({ VideoPlayerV: () => null }));
vi.mock('@/components/public/listing-chat', () => ({ ListingChat: () => null }));
vi.mock('@/components/public/map-block', () => ({ MapBlock: () => null }));
vi.mock('@/components/public/mortgage-calculator', () => ({ MortgageCalculator: () => null }));
vi.mock('@/components/public/agent-trust-signals', () => ({
  AgentTrustSignals: () => null,
  hasAgentTrustSignals: () => false,
}));
vi.mock('@phosphor-icons/react/dist/ssr', () => ({
  Bed: () => null,
  Bathtub: () => null,
  Car: () => null,
  Ruler: () => null,
}));
vi.mock('@/lib/turnstile-lang', () => ({ turnstileLang: () => 'en' }));
vi.mock('@reeltor/scheduling', () => ({ computeOpenSlots: async () => [] }));

// ── Helpers ─────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.resetModules();
});

// ── Tests ────────────────────────────────────────────────────────────────────

describe('not-found metadata is noindex', () => {
  it('/p page returns robots: { index: false } when listing not found', async () => {
    vi.doMock('@reeltor/listings', () => ({
      getListingByPublicSlug: async () => null,
      publicListingTitle: (l: { slug: string }) => l.slug,
      getReadyVideoForListing: async () => null,
      listPublicListingPhotosById: async () => [],
      getMarketProfile: () => ({ areaUnit: 'm2', code: 'US' }),
      resolveMarket: () => 'US',
    }));

    const { generateMetadata } = await import(
      '../src/app/[locale]/p/[slug]/page'
    );
    const md = await generateMetadata({
      params: Promise.resolve({ locale: 'en', slug: 'nope' }),
    });
    expect(md.robots).toEqual({ index: false });
  });

  it('/u agent page returns robots: { index: false } when profile not found', async () => {
    vi.doMock('@reeltor/listings', () => ({
      getPublicAgentProfile: async () => null,
      resolveAgentSlugLookup: async () => null,
      listPublicListings: async () => [],
      publicListingTitle: (l: { slug: string }) => l.slug,
      getMarketProfile: () => ({ areaUnit: 'm2', code: 'US' }),
      resolveMarket: () => 'US',
    }));

    const { generateMetadata } = await import(
      '../src/app/[locale]/u/[slug]/page'
    );
    const md = await generateMetadata({
      params: Promise.resolve({ locale: 'en', slug: 'ghost-agent' }),
    });
    expect(md.robots).toEqual({ index: false, follow: false });
  });

  it('/u listing detail page returns robots: { index: false } when listing not found', async () => {
    vi.doMock('@reeltor/listings', () => ({
      getPublicAgentProfile: async () => null,
      getListingPublicBySlug: async () => null,
      getReadyVideoForListing: async () => null,
      listPublicListingPhotosById: async () => [],
      publicListingTitle: (l: { slug: string }) => l.slug,
      getMarketProfile: () => ({ areaUnit: 'm2', code: 'US' }),
      resolveMarket: () => 'US',
      listPublicListings: async () => [],
    }));

    const { generateMetadata } = await import(
      '../src/app/[locale]/u/[slug]/listings/[listingSlug]/page'
    );
    const md = await generateMetadata({
      params: Promise.resolve({ locale: 'en', slug: 'agent', listingSlug: 'nope' }),
    });
    expect(md.robots).toEqual({ index: false });
  });

  it('/v page returns robots: { index: false } when video not found', async () => {
    // /v page now reads the DB via getPublicVideoBySlug (React cache()) instead
    // of self-fetching its own HTTP API. A null loader result → noindex.
    vi.doMock('@reeltor/listings', () => ({
      getPublicVideoBySlug: async () => null,
      getListingByPublicSlug: async () => null,
      listPublicListingPhotosById: async () => [],
      getMarketProfile: () => ({ areaUnit: 'm2', code: 'US' }),
      resolveMarket: () => 'US',
    }));

    const { generateMetadata } = await import(
      '../src/app/[locale]/v/[slug]/page'
    );
    const md = await generateMetadata({
      params: Promise.resolve({ locale: 'en', slug: 'nope' }),
    });
    expect(md.robots).toEqual({ index: false });
  });
});

// FIX 5 — public pages must set openGraph.url to the page's own
// (self-referencing) canonical, not fall back to the layout's homepage og:url.
// We assert og.url === alternates.canonical so the two can never diverge.
describe('public page openGraph.url === canonical (FIX 5)', () => {
  it('/u profile sets og:url to its own canonical', async () => {
    vi.doMock('@reeltor/listings', () => ({
      getPublicAgentProfile: async () => ({
        userId: '00000000-0000-4000-8000-000000000001',
        displayName: 'Jane Roe',
        bio: null,
        specialty: 'Resales',
        city: 'CABA',
      }),
      resolveAgentSlugLookup: async () => null,
      listPublicListings: async () => [],
      publicListingTitle: (l: { slug: string }) => l.slug,
      getMarketProfile: () => ({ areaUnit: 'm2', code: 'US' }),
      resolveMarket: () => 'US',
      workJidToE164: () => null,
    }));
    const { generateMetadata } = await import('../src/app/[locale]/u/[slug]/page');
    const md = await generateMetadata({
      params: Promise.resolve({ locale: 'en', slug: 'jane' }),
    });
    const og = md.openGraph as Record<string, unknown>;
    expect(og?.url).toBe('https://example.com/en/u/jane');
    expect(og?.url).toBe(md.alternates?.canonical);
  });

  it('/p listing sets og:url to its own canonical', async () => {
    vi.doMock('@reeltor/listings', () => ({
      getListingByPublicSlug: async () => ({
        slug: 'masaryk',
        disposition: null,
        neighborhood: 'Polanco',
        addressPublicPart: 'Av. Masaryk',
        priceCents: 100000,
        currency: 'usd',
        descriptionLong: 'A nice flat.',
      }),
      publicListingTitle: (l: { slug: string }) => l.slug,
      getReadyVideoForListing: async () => null,
      listPublicListingPhotosById: async () => [],
      getMarketProfile: () => ({ areaUnit: 'm2', code: 'US' }),
      resolveMarket: () => 'US',
    }));
    const { generateMetadata } = await import('../src/app/[locale]/p/[slug]/page');
    const md = await generateMetadata({
      params: Promise.resolve({ locale: 'en', slug: 'masaryk' }),
    });
    const og = md.openGraph as Record<string, unknown>;
    expect(og?.url).toBe('https://example.com/en/p/masaryk');
    expect(og?.url).toBe(md.alternates?.canonical);
  });

  it('/u listing-detail sets og:url to its own canonical', async () => {
    vi.doMock('@reeltor/listings', () => ({
      getPublicAgentProfile: async () => ({ displayName: 'Jane Roe' }),
      getListingPublicBySlug: async () => ({
        id: 'l1',
        slug: 'masaryk',
        priceCents: 100000,
        currency: 'usd',
        descriptionLong: 'A nice flat.',
      }),
      getReadyVideoForListing: async () => null,
      listPublicListingPhotosById: async () => [],
      publicListingTitle: (l: { slug: string }) => l.slug,
      getMarketProfile: () => ({ areaUnit: 'm2', code: 'US' }),
      resolveMarket: () => 'US',
      listPublicListings: async () => [],
    }));
    const { generateMetadata } = await import(
      '../src/app/[locale]/u/[slug]/listings/[listingSlug]/page'
    );
    const md = await generateMetadata({
      params: Promise.resolve({ locale: 'en', slug: 'jane', listingSlug: 'masaryk' }),
    });
    const og = md.openGraph as Record<string, unknown>;
    expect(og?.url).toBe('https://example.com/en/u/jane/listings/masaryk');
    expect(og?.url).toBe(md.alternates?.canonical);
  });
});

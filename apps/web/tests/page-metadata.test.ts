/**
 * Unit tests for per-page generateMetadata — canonical tags and noindex.
 *
 * These tests are pure/mocked: no Postgres needed.
 */
import { describe, it, expect, vi } from 'vitest';
import { buildPublicOpenGraph } from '../src/lib/seo-og';
import enMessages from '@reeltor/i18n/messages/en.json' with { type: 'json' };

// Mock @/env FIRST (hoisted) so publicHostName() reads the correct APP_URL
// without triggering the Zod parse against missing env vars.
vi.mock('@/env', () => ({
  env: {
    APP_URL: 'https://example.com',
    NEXT_PUBLIC_CUSTOM_BOOKING_URL: undefined,
    NEXT_PUBLIC_PRICE_SOLO_MONTHLY: 'price_solo_monthly_placeholder',
    NEXT_PUBLIC_PRICE_SOLO_ANNUAL: 'price_solo_annual_placeholder',
    NEXT_PUBLIC_PRICE_PRO_MONTHLY: 'price_pro_monthly_placeholder',
    NEXT_PUBLIC_PRICE_PRO_ANNUAL: 'price_pro_annual_placeholder',
  },
}));

// Stub next/navigation so client components in the module graph don't blow up.
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), forward: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
  notFound: () => { throw new Error('not found'); },
  redirect: () => { throw new Error('redirect'); },
}));

// Stub next/link (used by page and child components).
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: unknown }) => children,
}));

// Resolve a dotted key path against a nested object.
function resolve(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, k) => {
    if (acc != null && typeof acc === 'object' && k in (acc as Record<string, unknown>)) {
      return (acc as Record<string, unknown>)[k];
    }
    return undefined;
  }, obj);
}

vi.mock('next-intl/server', () => ({
  setRequestLocale: vi.fn(),
  getTranslations: async ({ namespace }: { namespace: string }) => {
    return (key: string) => {
      const fullKey = `${namespace}.${key}`;
      const v = resolve(enMessages, fullKey);
      if (typeof v !== 'string') throw new Error(`missing key ${fullKey}`);
      return v;
    };
  },
  getMessages: async () => ({}),
}));

// Stub auth so the pricing page doesn't try to spin up a real session.
vi.mock('@/auth', () => ({ auth: async () => null }));
// pricing/page.tsx now imports seatBillingEnabled to gate the marketing per-seat
// price. The real @/lib/seat-billing pulls in @/lib/stripe, which instantiates
// the Stripe client at module load and throws without a key under vitest. These
// metadata tests don't exercise seat pricing, so stub the one function used.
vi.mock('@/lib/seat-billing', () => ({ seatBillingEnabled: () => false }));

// ensureUser is imported by pricing/page.tsx.
vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => ({ id: 'test-user' }),
  DEV_BYPASS_ACTIVE: false,
}));

vi.mock('@/lib/marketing/loaders', () => ({
  loadMarketingPageData: async () => ({
    listings: [],
    posts: [],
    opportunities: [],
    postCredits: 0,
    touchupCredits: 0,
  }),
}));

// DB — pricing page queries subscriptions. Return empty result.
vi.mock('@reeltor/db', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({ limit: async () => [] }),
      }),
    }),
  },
  getReferralStats: async () => ({
    code: 'TEST123',
    invited: 0,
    converted: 0,
    creditsEarned: { messages: 0, videos: 0, touchups: 0 },
  }),
  getReferrerDisplayName: async () => null,
  getSetting: async () => undefined,
  getSettings: async () => ({}),
  needsInitialSetup: async () => false,
  publishSettingsInvalidation: async () => {},
  registerSettingsInvalidationPublisher: () => {},
  subscribeSettingsInvalidation: async () => {},
  subscriptions: { userId: 'userId', plan: 'plan', status: 'status' },
  listings: {},
  agentProfile: {},
  users: { email: { name: 'email' } },
}));

// Stub @reeltor/scheduling (used by book/page.tsx).
vi.mock('@reeltor/scheduling', () => ({
  computeOpenSlots: async () => [],
}));

// Stub heavy client components that would fail in Node environment.
vi.mock(
  '../src/app/[locale]/(marketing)/_components/pricing-card-grid',
  () => ({ PricingCardGrid: () => null }),
);
vi.mock(
  '../src/app/[locale]/(marketing)/_components/marketing-nav',
  () => ({ MarketingNav: () => null }),
);
vi.mock(
  '../src/app/[locale]/(marketing)/_components/scroll-reveal',
  () => ({ Reveal: ({ children }: { children: unknown }) => children }),
);
vi.mock(
  '../src/app/[locale]/(marketing)/_components/brand-lockup',
  () => ({ BrandLockup: () => null }),
);
vi.mock(
  '../src/app/[locale]/p/[slug]/book/BookingForm',
  () => ({ BookingForm: () => null }),
);
vi.mock('@/components/onboarding/interview-chat', () => ({
  InterviewChat: () => null,
}));
vi.mock('@/lib/sample-video', () => ({
  loadSampleVideoUrl: async () => null,
}));
vi.mock('@reeltor/listings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@reeltor/listings')>();
  return {
    ...actual,
    getStoredMatchListingsForLead: async () => [],
    rankListingsForLead: async () => [],
    getAgentProfileByUserId: async () => null,
  };
});
vi.mock('@reeltor/storage-notify/r2', () => ({
  publicDownload: async () => null,
}));
vi.mock('@/lib/leads', () => ({
  getLead: async () => null,
}));
vi.mock('@/app/[locale]/app/_components/share-video-actions', () => ({
  ShareVideoActions: () => null,
}));
vi.mock('@/app/[locale]/app/_components/share-text', () => ({
  buildWhatsAppShareText: () => '',
}));
vi.mock('@phosphor-icons/react', () =>
  new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (prop === 'then' || typeof prop === 'symbol') return undefined;
        return prop === '__esModule' ? true : () => null;
      },
    },
  ),
);
vi.mock('@phosphor-icons/react/dist/ssr', () =>
  new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (prop === 'then' || typeof prop === 'symbol') return undefined;
        return prop === '__esModule' ? true : () => null;
      },
    },
  ),
);

describe('buildPublicOpenGraph', () => {
  it('includes siteName, locale, alternateLocale', () => {
    const og = buildPublicOpenGraph('en');
    expect(og.siteName).toBe('Realtor');
    expect(og.locale).toBe('en_US');
    expect(og.alternateLocale).toEqual(['es_AR', 'pt_BR']);
  });
});

describe('terms/privacy canonical', () => {
  it('terms sets /terms canonical + suffixless title', async () => {
    const { generateMetadata } = await import('../src/app/[locale]/(marketing)/terms/page');
    const md = await generateMetadata({ params: Promise.resolve({ locale: 'en' }) });
    // Suffixless — the layout template appends '· Realtor' once at render.
    expect(md.title).toBe('Terms of Service');
    expect(md.alternates?.canonical).toBe('https://example.com/en/terms');
  });

  it('privacy sets /privacy canonical + suffixless title', async () => {
    const { generateMetadata } = await import('../src/app/[locale]/(marketing)/privacy/page');
    const md = await generateMetadata({ params: Promise.resolve({ locale: 'en' }) });
    // Suffixless — the layout template appends '· Realtor' once at render.
    expect(md.title).toBe('Privacy Policy');
    expect(md.alternates?.canonical).toBe('https://example.com/en/privacy');
  });

  // Step 2 (3.3) — x-default must be present on legal pages too (reciprocity).
  it('terms has x-default pointing at es-AR/terms', async () => {
    const { generateMetadata } = await import('../src/app/[locale]/(marketing)/terms/page');
    const md = await generateMetadata({ params: Promise.resolve({ locale: 'en' }) });
    expect(md.alternates?.languages?.['x-default']).toBe('https://example.com/es-AR/terms');
  });

  it('privacy has x-default pointing at es-AR/privacy', async () => {
    const { generateMetadata } = await import('../src/app/[locale]/(marketing)/privacy/page');
    const md = await generateMetadata({ params: Promise.resolve({ locale: 'en' }) });
    expect(md.alternates?.languages?.['x-default']).toBe('https://example.com/es-AR/privacy');
  });
});

// Step 2 (3.3) — per-marketing-page canonical uniformity across all 5 pages.
// Each page must: canonical = /en/<path>, x-default = /es-AR/<path>, and
// self-reference when rendered as es-AR. Static imports avoid Vite's
// dynamic-import-vars template-literal warning.
describe('marketing page canonical uniformity (Step 2 — 3.3)', () => {
  it('terms: canonical=/en/terms and x-default=/es-AR/terms', async () => {
    const { generateMetadata } = await import('../src/app/[locale]/(marketing)/terms/page');
    const md = await generateMetadata({ params: Promise.resolve({ locale: 'en' }) });
    expect(md.alternates?.canonical).toBe('https://example.com/en/terms');
    expect(md.alternates?.languages?.['x-default']).toBe('https://example.com/es-AR/terms');
  });
  it('terms: es-AR self-references canonical', async () => {
    const { generateMetadata } = await import('../src/app/[locale]/(marketing)/terms/page');
    const md = await generateMetadata({ params: Promise.resolve({ locale: 'es-AR' }) });
    expect(md.alternates?.canonical).toBe('https://example.com/es-AR/terms');
  });

  it('privacy: canonical=/en/privacy and x-default=/es-AR/privacy', async () => {
    const { generateMetadata } = await import('../src/app/[locale]/(marketing)/privacy/page');
    const md = await generateMetadata({ params: Promise.resolve({ locale: 'en' }) });
    expect(md.alternates?.canonical).toBe('https://example.com/en/privacy');
    expect(md.alternates?.languages?.['x-default']).toBe('https://example.com/es-AR/privacy');
  });
  it('privacy: es-AR self-references canonical', async () => {
    const { generateMetadata } = await import('../src/app/[locale]/(marketing)/privacy/page');
    const md = await generateMetadata({ params: Promise.resolve({ locale: 'es-AR' }) });
    expect(md.alternates?.canonical).toBe('https://example.com/es-AR/privacy');
  });
});

// FIX 4 — each marketing subpage must emit its OWN openGraph with og:url set
// to the page's own canonical (previously they set no openGraph and inherited
// the homepage layout's og:url = the homepage URL). og:title is brand-suffixed
// explicitly (OG titles aren't subject to the layout title.template).
describe('marketing subpage openGraph (FIX 4)', () => {
  // `ownCard`: the route ships a sibling opengraph-image.tsx. Those pages must
  // NOT set openGraph.images / twitter.images — Next only applies the
  // file-based card when the page leaves images unspecified.
  const cases: { name: string; importPath: string; path: string; ogTitle: string; ownCard?: boolean }[] = [
    {
      name: 'terms',
      importPath: '../src/app/[locale]/(marketing)/terms/page',
      path: 'terms',
      ogTitle: 'Terms of Service · Realtor',
    },
    {
      name: 'privacy',
      importPath: '../src/app/[locale]/(marketing)/privacy/page',
      path: 'privacy',
      ogTitle: 'Privacy Policy · Realtor',
    },
  ];

  for (const c of cases) {
    it(`${c.name}: og:url = own canonical, branded og/twitter title, OG image set`, async () => {
      const { generateMetadata } = await import(c.importPath);
      const md = await generateMetadata({ params: Promise.resolve({ locale: 'en' }) });
      const og = md.openGraph as Record<string, unknown>;
      expect(og?.url).toBe(`https://example.com/en/${c.path}`);
      expect(og?.title).toBe(c.ogTitle);
      expect(og?.type).toBe('website');
      expect(og?.siteName).toBe('Realtor');
      const tw = md.twitter as Record<string, unknown>;
      expect(tw?.card).toBe('summary_large_image');
      expect(tw?.title).toBe(c.ogTitle);
      if (c.ownCard) {
        expect(Object.hasOwn(og, 'images')).toBe(false);
        expect(Object.hasOwn(tw, 'images')).toBe(false);
      } else {
        // OG image is the shared 1200×630 marketing card.
        expect(og?.images).toEqual([
          { url: '/images/seo/reeltor-og.png', width: 1200, height: 630, alt: 'Realtor AI WhatsApp assistant for real estate agents' },
        ]);
        expect(tw?.images).toEqual(['/images/seo/reeltor-og.png']);
      }
    });

    it(`${c.name}: es-AR og:url self-references the es-AR canonical`, async () => {
      const { generateMetadata } = await import(c.importPath);
      const md = await generateMetadata({ params: Promise.resolve({ locale: 'es-AR' }) });
      const og = md.openGraph as Record<string, unknown>;
      expect(og?.url).toBe(`https://example.com/es-AR/${c.path}`);
    });
  }
});

describe('booking page noindex', () => {
  it('booking page has a specific noindex title', async () => {
    const mod = await import('../src/app/[locale]/p/[slug]/book/page');
    const md = await (mod as any).generateMetadata({
      params: Promise.resolve({ locale: 'en', slug: 'puerto-madero' }),
    });
    expect(md.title).toBe('Book a viewing');
    expect(md.robots).toEqual({ index: false, follow: true });
  });
});

describe('app route metadata titles', () => {
  it('onboarding interview page sets a route-specific title', async () => {
    const mod = await import('../src/app/[locale]/app/onboarding/interview/page');
    const md = await (mod as any).generateMetadata({
      params: Promise.resolve({ locale: 'en' }),
    });
    expect(md.title).toBe('Setup interview');
  });

  it('lead matches page sets a route-specific title', async () => {
    const mod = await import('../src/app/[locale]/app/leads/[id]/matches/page');
    const md = await (mod as any).generateMetadata({
      params: Promise.resolve({ locale: 'en', id: 'lead-1' }),
    });
    expect(md.title).toBe('All matched listings');
  });
});

describe('live QA metadata closure', () => {
  it('app Marketing uses the app Marketing title, not the public homepage title', async () => {
    const { generateMetadata } = await import(
      '../src/app/[locale]/app/marketing/page'
    );
    const md = await generateMetadata({ params: Promise.resolve({ locale: 'en' }) });
    expect(md.title).toBe('Marketing');
  }, 40_000);

  it('sign-in has a page-specific auth title', async () => {
    const { generateMetadata } = await import(
      '../src/app/[locale]/(auth)/sign-in/[[...sign-in]]/page'
    );
    const md = await generateMetadata({ params: Promise.resolve({ locale: 'en' }) });
    expect(md.title).toBe('Welcome back');
  });

  it('sign-up has a page-specific auth title', async () => {
    const { generateMetadata } = await import(
      '../src/app/[locale]/(auth)/sign-up/[[...sign-up]]/page'
    );
    const md = await generateMetadata({ params: Promise.resolve({ locale: 'en' }) });
    expect(md.title).toBe('Create your account');
  });
});

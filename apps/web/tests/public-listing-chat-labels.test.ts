import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ListingChatMock = vi.hoisted(() => vi.fn(() => null));

vi.mock('@/env', () => ({
  env: {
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

vi.mock('next-intl/server', () => ({
  setRequestLocale: vi.fn(),
  getTranslations: async ({ namespace }: { namespace: string }) => {
    return (key: string, vars?: Record<string, unknown>) => {
      if (namespace === 'publicListing' && key === 'chat.remaining') {
        if (!vars || vars.count === undefined) {
          throw new Error('FORMATTING_ERROR: count missing');
        }
        return `${vars.count} questions left`;
      }
      if (key === 'chat.greeting' || key === 'chat.greetingAiOff') {
        return `Greeting for ${vars?.agent ?? 'agent'}`;
      }
      if (key === 'chat.captureBody') return `Capture ${vars?.agent ?? 'agent'}`;
      if (key === 'footer.rights') return `© ${vars?.year ?? 'year'}`;
      if (key === 'disclosure') return `Disclosure ${vars?.agent ?? 'agent'}`;
      if (key === 'waCta.prefillListing') return `Message ${vars?.title ?? 'listing'}`;
      return `${namespace}.${key}`;
    };
  },
}));

vi.mock('@reeltor/listings', () => ({
  DEMO_AGENT_SLUG: 'reeltor-demo',
  getListingByPublicSlug: async () => ({
    id: 'listing-1',
    slug: 'greenwich-penthouse',
    publicSlug: 'greenwich-penthouse',
    status: 'active',
    acceptsViewings: true,
    addressFull: null,
    addressPublicPart: 'Greenwich St, Tribeca',
    priceCents: 489500000,
    currency: 'USD',
    beds: 3,
    baths: 2,
    m2: null,
    m2Covered: null,
    operationType: 'sale',
    propertyType: 'apartment',
    neighborhood: null,
    market: 'US',
    fees: [],
    parkingSpots: null,
    floor: null,
    age: null,
    orientation: null,
    disposition: null,
    amenities: [],
    descriptionLong: 'A bright penthouse.',
    lat: null,
    lng: null,
    agentSlug: 'emily-chen-nyc',
    agentDisplayName: 'Emily Chen',
    agentBio: null,
    agentSpecialty: null,
    agentCity: 'New York',
    agentAvatarR2Key: null,
    agentPalette: null,
    agentWhatsappE164: '+15551234567',
    agentLicenseNumber: null,
    agentAreasServed: [],
    agentInstagram: null,
    agentTiktok: null,
    agentBusinessHours: null,
    agentTimezone: 'America/New_York',
    agentMarket: 'US',
    agentWebChatAiEnabled: true,
  }),
  publicListingTitle: (listing: { addressPublicPart: string | null; slug: string }) =>
    listing.addressPublicPart ?? listing.slug,
  getReadyVideoForListing: async () => null,
  listPublicListingPhotosById: async () => [],
  getMarketProfile: () => ({ areaUnit: 'sqft', code: 'US' }),
  resolveMarket: () => 'US',
  computePricePerArea: () => null,
}));

vi.mock('@reeltor/storage-notify/r2', () => ({
  publicDownload: async () => 'https://cdn.example.com/photo.jpg',
}));

vi.mock('@/lib/format-price', () => ({
  formatPrice: () => 'USD 4,895,000',
}));
vi.mock('@/lib/format-area', () => ({
  formatAreaUnit: () => '1,200 ft²',
}));
vi.mock('@/lib/initials', () => ({ initials: () => 'EC' }));
vi.mock('@/lib/wa-deep-link', () => ({ buildWaUrl: () => 'https://wa.me/test' }));
vi.mock('@/lib/public-url', () => ({
  publicProfileUrlAbsolute: (slug: string) => `https://example.com/u/${slug}`,
  publicHostName: () => 'example.com',
  publicOrigin: () => 'https://example.com',
  buildLocaleAlternates: (locale: string, path: string) => ({
    canonical: `https://example.com/${locale}${path}`,
  }),
}));
vi.mock('@/lib/turnstile-lang', () => ({ turnstileLang: () => 'en' }));

vi.mock('../src/app/[locale]/p/[slug]/_view-tracker', () => ({ ViewTracker: () => null }));
vi.mock('../src/app/[locale]/p/[slug]/_video-hero', () => ({ VideoHero: () => null }));
vi.mock('../src/app/[locale]/p/[slug]/_photo-gallery', () => ({ PhotoGallery: () => null }));
vi.mock('../src/app/[locale]/p/[slug]/_photo-hero', () => ({ PhotoHero: () => null }));
vi.mock('../src/app/[locale]/p/[slug]/_event-beacons', () => ({ ShareListingWithBeacon: () => null }));
vi.mock('../src/app/[locale]/u/[slug]/listings/[listingSlug]/_jsonld', () => ({ ListingJsonLd: () => null }));
vi.mock('../src/app/[locale]/u/[slug]/listings/[listingSlug]/_video-jsonld', () => ({ VideoJsonLd: () => null }));
vi.mock('../src/app/[locale]/u/[slug]/listings/[listingSlug]/_breadcrumb-jsonld', () => ({ BreadcrumbJsonLd: () => null }));
vi.mock('../src/app/[locale]/u/[slug]/listings/[listingSlug]/_gallery', () => ({ ListingGallery: () => null }));
vi.mock('@/components/public/listing-chat', () => ({ ListingChat: ListingChatMock }));
vi.mock('@/components/public/public-footer', () => ({
  PublicFooter: () => null,
  publicFooterLegal: () => undefined,
}));
vi.mock('@/components/public/map-block', () => ({ MapBlock: () => null }));
vi.mock('@/components/public/mortgage-calculator', () => ({
  MortgageCalculator: () => null,
  // F-007 gate is imported by listing pages; mock must export it or render throws.
  supportsMortgageEstimate: () => true,
}));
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

function findElementByType(
  node: React.ReactNode,
  type: unknown,
): React.ReactElement<Record<string, unknown>> | null {
  if (!node) return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const match = findElementByType(child, type);
      if (match) return match;
    }
    return null;
  }
  if (!React.isValidElement(node)) return null;
  if (node.type === type) return node as React.ReactElement<Record<string, unknown>>;
  const props = node.props as { children?: React.ReactNode };
  return findElementByType(props.children, type);
}

describe('public listing chat labels', () => {
  beforeEach(() => {
    vi.resetModules();
    ListingChatMock.mockClear();
  });

  it('passes the remaining-count template with the count placeholder intact', async () => {
    const { default: PublicListingShortPage } = await import(
      '../src/app/[locale]/p/[slug]/page'
    );

    const tree = await PublicListingShortPage({
      params: Promise.resolve({ locale: 'en', slug: 'greenwich-penthouse' }),
    });
    const chatElement = findElementByType(tree, ListingChatMock);
    const labels = chatElement?.props.labels as
      | { remainingLabel?: string; captureTitleNoWa?: string }
      | undefined;

    expect(labels?.remainingLabel).toBe('{count} questions left');
    // Agents without WhatsApp must not ask the buyer for a WhatsApp number.
    expect(labels?.captureTitleNoWa).toBe('publicListing.chat.captureTitleNoWa');
  });

  it('passes the remaining-count template from the shared listing detail view', async () => {
    const { ListingDetailView } = await import('../src/components/public/listing-detail-view');

    const tree = ListingDetailView({
      data: {
        agent: {
          userId: 'user-1',
          slug: 'reeltor-demo',
          displayName: 'Realtor Demo',
          bio: null,
          specialty: null,
          city: 'Buenos Aires',
          avatarR2Key: null,
          voiceSampleR2Key: null,
          languages: ['es'],
          market: 'AR',
          licenseNumber: null,
          areasServed: [],
          instagramHandle: null,
          tiktokHandle: null,
          businessHours: null,
          timezone: 'America/Argentina/Buenos_Aires',
          webChatAiEnabled: true,
        },
        listing: {
          id: 'listing-1',
          userId: 'user-1',
          slug: 'demo-recoleta-clasico',
          publicSlug: 'demo-recoleta-clasico',
          status: 'active',
          operationType: 'sale',
          addressFull: 'Av. Callao 1200, Recoleta, CABA',
          addressPublicPart: 'Recoleta, CABA',
          priceCents: 32000000,
          currency: 'USD',
          beds: 3,
          baths: 2,
          m2: 110,
          m2Covered: null,
          market: 'AR',
          fees: [],
          propertyType: 'apartment',
          neighborhood: 'Recoleta',
          parkingSpots: null,
          floor: null,
          age: null,
          orientation: null,
          disposition: null,
          lat: null,
          lng: null,
          amenities: [],
          descriptionLong: 'A classic Recoleta apartment.',
          notes: null,
          fieldVisibility: null,
          isSample: false,
          isDemo: true,
          isPublished: true,
          publishedAt: new Date('2026-01-01T00:00:00.000Z'),
          acceptsViewings: true,
          rentalRequirements: null,
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        },
        photos: [],
        heroUrl: null,
        readyVideo: null,
        videoMasterUrl: null,
        avatarUrl: null,
        listingUrlAbsolute: 'https://example.com/en/u/reeltor-demo/listings/demo-recoleta-clasico',
        waUrl: null,
        areaUnit: 'm2',
        areaSymbol: 'm²',
        isOwnerView: false,
      } as never,
      locale: 'en',
      slug: 'reeltor-demo',
      listingSlug: 'demo-recoleta-clasico',
      t: {
        listings: (key: string) => `listings.${key}`,
        public: (key: string, vars?: Record<string, string | number | Date>) => {
          if (key === 'footer.rights') return `© ${vars?.year ?? 'year'}`;
          if (key === 'disclosure') return `Disclosure ${vars?.agent ?? 'agent'}`;
          return `publicSite.${key}`;
        },
        publicListing: (key: string, vars?: Record<string, string | number | Date>) => {
          if (key === 'chat.remaining') {
            if (!vars || vars.count === undefined) {
              throw new Error('FORMATTING_ERROR: count missing');
            }
            return `${vars.count} questions left`;
          }
          if (key === 'chat.greeting' || key === 'chat.greetingAiOff') {
            return `Greeting for ${vars?.agent ?? 'agent'}`;
          }
          if (key === 'chat.captureBody') return `Capture ${vars?.agent ?? 'agent'}`;
          return `publicListing.${key}`;
        },
      },
      env: { turnstileSiteKey: null, turnstileLang: 'en' },
    });

    const chatElement = findElementByType(tree, ListingChatMock);
    const labels = chatElement?.props.labels as
      | { remainingLabel?: string; captureTitleNoWa?: string }
      | undefined;

    expect(labels?.remainingLabel).toBe('{count} questions left');
    // Agents without WhatsApp must not ask the buyer for a WhatsApp number.
    expect(labels?.captureTitleNoWa).toBe('publicListing.chat.captureTitleNoWa');
  });
});

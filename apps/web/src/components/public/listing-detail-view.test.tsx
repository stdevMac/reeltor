// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ListingDetailView } from './listing-detail-view';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('@/app/[locale]/u/[slug]/listings/[listingSlug]/_gallery', () => ({
  HERO_SIZES: '100vw',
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
vi.mock('@/app/[locale]/u/[slug]/listings/[listingSlug]/_view-tracker', () => ({
  ViewTracker: () => null,
}));
vi.mock('@/components/public/listing-chat', () => ({
  ListingChat: ({ avoidMobileBottomBar }: { avoidMobileBottomBar?: boolean }) => (
    <div data-testid="listing-chat" data-avoid={String(!!avoidMobileBottomBar)} />
  ),
}));
vi.mock('@/components/public/map-block', () => ({ MapBlock: () => null }));
vi.mock('@/components/public/mortgage-calculator', () => ({ MortgageCalculator: () => null }));
vi.mock('@/components/public/public-footer', () => ({
  PublicFooter: () => null,
  publicFooterLegal: () => undefined,
}));

const tBag = {
  listings: (k: string) => k,
  public: (k: string, v?: Record<string, unknown>) =>
    k === 'moreFromAgent' || k === 'seeAgentActiveListings'
      ? `${k}:${v?.agent ?? ''}`
      : k,
  publicListing: (k: string) => k,
};

function makeData(overrides: Record<string, unknown> = {}) {
  return {
    agent: {
      userId: 'agent-1',
      slug: 'sofia-martinez',
      displayName: 'Sofia Martinez',
      bio: 'Palermo specialist',
      specialty: 'Palermo',
      city: 'Buenos Aires',
      avatarR2Key: null,
      voiceSampleR2Key: null,
      languages: ['es-AR'],
      market: 'AR' as const,
      licenseNumber: 'CUCICBA 4321',
      areasServed: ['Palermo', 'Recoleta'],
      instagramHandle: 'sofiarealestate',
      tiktokHandle: null,
      businessHours: 'Mon-Fri 9-18',
      timezone: 'America/Argentina/Buenos_Aires',
      webChatAiEnabled: true,
    },
    listing: {
      id: 'listing-1',
      userId: 'agent-1',
      slug: 'palermo-loft',
      publicSlug: 'palermo-pub',
      status: 'active' as const,
      operationType: 'sale' as const,
      addressFull: null,
      addressPublicPart: 'Palermo Loft',
      priceCents: 25_000_000,
      currency: 'USD',
      beds: 2,
      baths: 1,
      m2: 80,
      m2Covered: null,
      market: 'AR' as const,
      fees: [],
      propertyType: 'apartment' as const,
      neighborhood: 'Palermo',
      parkingSpots: null,
      floor: null,
      age: null,
      orientation: null,
      disposition: null,
      lat: null,
      lng: null,
      amenities: [],
      descriptionLong: 'Bright loft',
      notes: null,
      fieldVisibility: null,
      isSample: false,
      isDemo: false,
      isPublished: true,
      publishedAt: new Date('2026-01-01'),
      acceptsViewings: false,
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-01'),
    },
    photos: [],
    heroUrl: null,
    readyVideo: {
      id: 'vid-1',
      masterR2Key: 'v.mp4',
      streamableUrl: null,
      createdAt: new Date('2026-01-01'),
      publicSlug: 'vid-slug',
    },
    videoMasterUrl: 'https://cdn.example.com/v.mp4',
    avatarUrl: null,
    listingUrlAbsolute: 'https://example.com/en/u/sofia-martinez/listings/palermo-loft',
    waPhone: null,
    waUrl: null,
    areaUnit: 'm2' as const,
    areaSymbol: 'm²' as const,
    isOwnerView: false,
    isAiVideo: false,
    otherActiveListings: [
      {
        id: 'other-1',
        slug: 'recoleta-flat',
        publicSlug: 'recoleta-pub',
        title: 'Recoleta Flat',
        priceCents: 30_000_000,
        currency: 'USD',
        operationType: 'sale' as const,
        beds: 3,
        baths: 2,
        m2: 110,
        market: 'AR' as const,
        areaUnit: 'm2' as const,
        thumbUrl: null,
      },
    ],
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
});

describe('ListingDetailView parity', () => {
  it('renders trust signals, mobile agent card, OpenChatCtaButton when waUrl is null, more properties, and gates aiVideoBadge', () => {
    const { container } = render(
      <ListingDetailView
        data={makeData() as never}
        locale="en"
        slug="sofia-martinez"
        listingSlug="palermo-loft"
        t={tBag}
        env={{ turnstileSiteKey: null, turnstileLang: 'en' }}
      />,
    );

    expect(screen.getByTestId('sidebar-open-chat-cta')).toBeTruthy();
    expect(screen.getByTestId('mobile-open-chat-cta')).toBeTruthy();
    expect(screen.getByTestId('mobile-agent-card')).toBeTruthy();
    expect(screen.getByTestId('more-from-agent').textContent).toContain('Recoleta Flat');
    expect(container.textContent).toContain('CUCICBA 4321');
    expect(container.textContent).not.toContain('aiVideoBadge');
    expect(screen.getByTestId('listing-chat').getAttribute('data-avoid')).toBe('true');
  });

  it('shows aiVideoBadge when isAiVideo=true and shows See active listings CTA on sold listings', () => {
    const soldData = makeData({
      isAiVideo: true,
      listing: {
        ...makeData().listing,
        status: 'sold' as const,
      },
    });
    const { container } = render(
      <ListingDetailView
        data={soldData as never}
        locale="en"
        slug="sofia-martinez"
        listingSlug="palermo-loft"
        t={tBag}
        env={{ turnstileSiteKey: null, turnstileLang: 'en' }}
      />,
    );

    expect(container.textContent).toContain('aiVideoBadge');
    expect(screen.getByTestId('sold-see-agent-cta').getAttribute('href')).toBe(
      '/en/u/sofia-martinez',
    );
    expect(screen.queryByTestId('listing-chat')).toBeNull();
  });
});

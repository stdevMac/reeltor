// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { AgentProfileView } from './agent-profile-view';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('@/components/public/public-footer', () => ({
  PublicFooter: ({ disclosure }: { disclosure?: string }) => disclosure ?? null,
  publicFooterLegal: () => undefined,
}));

const tBag = {
  listings: (k: string) => k,
  public: (k: string, v?: Record<string, unknown>) =>
    k === 'browsePropertiesCta' ? `Browse ${v?.count ?? 0} properties` : k,
};

function makeProfileData(overrides: Record<string, unknown> = {}) {
  return {
    profile: {
      userId: 'u1',
      slug: 'jane-doe',
      displayName: 'Jane Doe',
      bio: 'Expert',
      specialty: 'Palermo',
      city: 'Buenos Aires',
      avatarR2Key: null,
      voiceSampleR2Key: null,
      languages: [],
      market: 'AR' as const,
      licenseNumber: null,
      areasServed: [],
      instagramHandle: null,
      tiktokHandle: null,
      businessHours: null,
      timezone: null,
      webChatAiEnabled: true,
    },
    listings: [
      {
        id: 'l1',
        userId: 'u1',
        slug: 'loft-1',
        publicSlug: 'pub-loft-1',
        status: 'active' as const,
        operationType: 'sale' as const,
        addressFull: null,
        addressPublicPart: 'Loft One',
        priceCents: 20_000_000,
        currency: 'USD',
        beds: 2,
        baths: 1,
        m2: 75,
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
        descriptionLong: null,
        notes: null,
        fieldVisibility: null,
        isSample: false,
        isDemo: false,
        isPublished: true,
        publishedAt: new Date('2026-01-01'),
        acceptsViewings: true,
        createdAt: new Date('2026-01-01'),
        updatedAt: new Date('2026-01-01'),
      },
      {
        id: 'l2',
        userId: 'u1',
        slug: 'house-2',
        publicSlug: null,
        status: 'active' as const,
        operationType: 'rent' as const,
        addressFull: null,
        addressPublicPart: 'House Two',
        priceCents: 150_000,
        currency: 'USD',
        beds: 3,
        baths: 2,
        m2: 140,
        m2Covered: null,
        market: 'AR' as const,
        fees: [],
        propertyType: 'house' as const,
        neighborhood: 'Belgrano',
        parkingSpots: null,
        floor: null,
        age: null,
        orientation: null,
        disposition: null,
        lat: null,
        lng: null,
        amenities: [],
        descriptionLong: null,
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
    ],
    visibleCount: 2,
    avatarUrl: null,
    voiceSampleUrl: null,
    agentTrustFields: {
      licenseNumber: null,
      areasServed: [],
      instagram: null,
      tiktok: null,
      businessHours: null,
      timezone: null,
    },
    waPhone: null,
    ctaHref: null,
    telegramHref: null,
    listingPhotos: {},
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
});

describe('AgentProfileView upgrades', () => {
  it('links non-demo cards to /p/{publicSlug} with /u/{slug}/listings/{l.slug} fallback, renders filter pills, and shows Browse CTA when ctaHref is null', () => {
    render(
      <AgentProfileView
        data={makeProfileData() as never}
        locale="en"
        slug="jane-doe"
        t={tBag}
      />,
    );

    const browseCta = screen.getByTestId('browse-properties-cta');
    expect(browseCta.getAttribute('href')).toBe('#listings-grid');
    expect(browseCta.textContent).toContain('Browse 2 properties');

    expect(screen.getByTestId('storefront-filters')).toBeTruthy();

    const links = screen
      .getAllByTestId('storefront-listing-card')
      .map((card) => card.querySelector('a')?.getAttribute('href'));
    expect(links).toEqual(['/en/p/pub-loft-1', '/en/u/jane-doe/listings/house-2']);
  });

  it('renders Telegram CTA when ctaHref is null and telegramHref is set', () => {
    render(
      <AgentProfileView
        data={makeProfileData({ telegramHref: 'https://t.me/JaneBot' }) as never}
        locale="en"
        slug="jane-doe"
        t={tBag}
      />,
    );

    const tg = screen.getByTestId('storefront-telegram-cta');
    expect(tg.getAttribute('href')).toBe('https://t.me/JaneBot');
    expect(screen.queryByTestId('browse-properties-cta')).toBeNull();
  });

  it('speaks of an AI assistant only when there is one', () => {
    const view = (aiConfigured: boolean) => (
      <AgentProfileView
        data={makeProfileData() as never}
        locale="en"
        slug="jane-doe"
        t={tBag}
        aiConfigured={aiConfigured}
      />
    );
    const { container, rerender } = render(view(false));
    expect(container.textContent).not.toContain('disclosure');
    rerender(view(true));
    expect(container.textContent).toContain('disclosure');
  });
});

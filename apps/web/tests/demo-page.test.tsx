// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, it, expect, vi } from 'vitest';

const loadAgentProfilePageMock = vi.hoisted(() => vi.fn());

// Mock the loader so the route metadata test doesn't need a DB.
vi.mock('@/lib/public-page-loaders', () => ({
  loadAgentProfilePage: loadAgentProfilePageMock,
}));

// Mock env to avoid Zod parse failure on missing env vars.
vi.mock('@/env', () => ({
  env: {
    APP_URL: 'https://example.com',
    DEMO_CALL_BOOKING_URL: undefined,
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: undefined,
  },
}));

vi.mock('next-intl/server', () => ({
  setRequestLocale: vi.fn(),
  getTranslations: async ({ namespace }: { namespace: string }) => {
    const t = (key: string) => `[${namespace}.${key}]`;
    t.raw = (key: string) => [`[${namespace}.${key}.0]`];
    return t;
  },
  getMessages: async () => ({}),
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
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock('@reeltor/listings', () => ({
  DEMO_AGENT_SLUG: 'reeltor-demo',
  getPublicAgentProfile: vi.fn(async () => null),
  listPublicListings: vi.fn(async () => []),
  publicListingTitle: (l: { slug: string }) => l.slug,
  getMarketProfile: () => ({ areaUnit: 'm2', code: 'US' }),
  resolveMarket: () => 'US',
}));

vi.mock('@/components/public/agent-profile-view', () => ({
  AgentProfileView: () => <div data-testid="seeded-demo" />,
}));

import DemoHubPage, { generateMetadata } from '@/app/[locale]/demo/page';

beforeEach(() => {
  loadAgentProfilePageMock.mockReset();
  loadAgentProfilePageMock.mockResolvedValue({ kind: 'ok', data: {} });
});

describe('/demo hub metadata', () => {
  it('is indexable', async () => {
    const md = await generateMetadata({ params: Promise.resolve({ locale: 'en' }) });
    expect(md.robots).toMatchObject({ index: true });
  });

  it('has a /demo canonical', async () => {
    const md = await generateMetadata({ params: Promise.resolve({ locale: 'en' }) });
    expect(md.alternates?.canonical).toBe('https://example.com/en/demo');
  });
});

describe('/demo hub offline fallback', () => {
  it('renders the fallback CTA page when the seeded demo agent is unavailable', async () => {
    loadAgentProfilePageMock.mockResolvedValueOnce({ kind: 'not_found' });

    const ui = await DemoHubPage({
      params: Promise.resolve({ locale: 'en' }),
    });
    render(ui);

    expect(screen.queryByTestId('seeded-demo')).toBeNull();
    expect(screen.getByText('[try.badge]')).toBeTruthy();
    expect(screen.getByText('[try.title]')).toBeTruthy();
    expect(screen.getByText('[try.subtitle]')).toBeTruthy();
    expect(screen.getByRole('link', { name: '[try.endCta]' }).getAttribute('href')).toBe(
      '/en/sign-up',
    );
    expect(screen.getByRole('link', { name: '[try.navSignIn]' }).getAttribute('href')).toBe(
      '/en/sign-in',
    );
  });
});

describe('/demo hub locale passthrough', () => {
  it('passes the request locale into the profile loader for copy overlay', async () => {
    loadAgentProfilePageMock.mockResolvedValueOnce({ kind: 'ok', data: {} });
    await DemoHubPage({ params: Promise.resolve({ locale: 'pt-BR' }) });
    expect(loadAgentProfilePageMock).toHaveBeenCalledWith(
      expect.objectContaining({ includeDemo: true, locale: 'pt-BR' }),
    );
  });

  it('passes en locale for English showcase', async () => {
    loadAgentProfilePageMock.mockResolvedValueOnce({ kind: 'ok', data: {} });
    await DemoHubPage({ params: Promise.resolve({ locale: 'en' }) });
    expect(loadAgentProfilePageMock).toHaveBeenCalledWith(
      expect.objectContaining({ includeDemo: true, locale: 'en' }),
    );
  });
});

import { describe, expect, it, vi } from 'vitest';

vi.mock('next-intl/server', () => ({
  getMessages: vi.fn(async () => ({})),
  getTranslations: vi.fn(),
  setRequestLocale: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('not found');
  }),
}));

vi.mock('@/components/cookie-consent', () => ({
  CookieConsent: () => null,
}));

vi.mock('@/lib/public-url', () => ({
  publicHostName: () => 'example.com',
}));

vi.mock('geist/font/sans', () => ({
  GeistSans: { variable: 'geist-sans' },
}));

vi.mock('geist/font/mono', () => ({
  GeistMono: { variable: 'geist-mono' },
}));

vi.mock('next/font/local', () => ({
  default: () => ({ variable: 'fraunces' }),
}));

import LocaleLayout from '@/app/[locale]/layout';

describe('LocaleLayout', () => {
  it('marks smooth scroll behavior on the root html for Next route transitions', async () => {
    const element = await LocaleLayout({
      children: <main>content</main>,
      params: Promise.resolve({ locale: 'en' }),
    });

    expect(element.type).toBe('html');
    expect(element.props['data-scroll-behavior']).toBe('smooth');
  });
});

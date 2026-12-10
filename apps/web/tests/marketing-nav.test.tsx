// @vitest-environment happy-dom
//
// Unit tests for the shared <MarketingNav>. The marketing landing page,
// /pricing, /privacy and /terms all render this one component, so its
// behaviour is what makes every marketing surface's header consistent.
//
// The load-bearing guarantee here is that the section nav links are
// prefixed with the locale landing path (e.g. `/en/#outcomes`). The
// anchor targets only exist on the landing page, so a bare `#outcomes`
// is a dead link from /pricing, /privacy and /terms. Prefixing them
// keeps the links live from every marketing page.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '@reeltor/i18n/messages/en.json' with { type: 'json' };
import type { Messages } from '@reeltor/i18n';
import { clientNamespacesForRoute, pickClientMessages } from '../src/lib/client-messages';

// MarketingNav pulls in LocaleSwitcher, which reaches for the next-intl
// navigation hooks. Mock them so the inline switcher renders without a
// real Next request/router context.
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({
    replace: vi.fn(),
    push: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    refresh: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/pricing',
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import { MarketingNav } from '../src/app/[locale]/(marketing)/_components/marketing-nav';

afterEach(() => {
  cleanup();
});

const labels = {
  brand: 'Realtor',
  problem: 'The problem',
  surfaces: 'Surfaces',
  pricing: 'Pricing',
  teams: 'Teams',
  compare: 'Compare',
  signIn: 'Sign in',
  ctaShort: 'Start',
  dashboard: 'Dashboard',
  toggleMenu: 'Menu',
};

function renderNav(overrides: Partial<{ signedIn: boolean; locale: 'en' | 'es-AR' | 'pt-BR' }> = {}) {
  const { signedIn = false, locale = 'en' } = overrides;
  const messages = pickClientMessages(
    enMessages as Messages,
    clientNamespacesForRoute('public'),
  );
  return render(
    <NextIntlClientProvider locale={locale} messages={messages}>
      <MarketingNav
        labels={labels}
        signInHref={`/${locale}/sign-in`}
        signUpHref={`/${locale}/register`}
        dashboardHref={`/${locale}/app`}
        signedIn={signedIn}
        locale={locale}
      />
    </NextIntlClientProvider>,
  );
}

describe('MarketingNav — public nav links', () => {
  it('renders locale-prefixed demo and help links without dead hash links', () => {
    const { container } = renderNav({ locale: 'en' });
    expect(container.querySelector('a[href="/en/demo"]')).not.toBeNull();
    expect(container.querySelector('a[href="/en/help"]')).not.toBeNull();
    expect(container.querySelector('a[href^="#"]')).toBeNull();
  });

  it('honours the active locale prefix', () => {
    const { container } = renderNav({ locale: 'pt-BR' });
    expect(container.querySelector('a[href="/pt-BR/demo"]')).not.toBeNull();
    expect(container.querySelector('a[href="/pt-BR/help"]')).not.toBeNull();
  });

  it('brand lockup links to the locale landing page', () => {
    const { container } = renderNav({ locale: 'en' });
    const marks = container.querySelectorAll('a[href="/en"]');
    expect(marks.length).toBeGreaterThan(0);
  });
});

describe('MarketingNav — globe language switcher', () => {
  it('renders exactly one inline globe switcher trigger', () => {
    renderNav();
    const triggers = screen.getAllByRole('button', { name: /change language/i });
    expect(triggers).toHaveLength(1);
    expect(triggers[0].getAttribute('aria-haspopup')).toBe('menu');
  });
});

describe('MarketingNav — auth CTA branches', () => {
  it('shows sign-in + register when logged out', () => {
    const { container } = renderNav({ signedIn: false, locale: 'en' });
    expect(container.querySelector('a[href="/en/sign-in"]')).not.toBeNull();
    expect(container.querySelector('a[href="/en/register"]')).not.toBeNull();
    expect(container.querySelector('a[href="/en/app"]')).toBeNull();
  });

  it('collapses to a dashboard link when signed in', () => {
    const { container } = renderNav({ signedIn: true, locale: 'en' });
    expect(container.querySelector('a[href="/en/app"]')).not.toBeNull();
    expect(container.querySelector('a[href="/en/register"]')).toBeNull();
  });
});

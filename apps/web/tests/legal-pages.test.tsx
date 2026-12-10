// @vitest-environment happy-dom
//
// Smoke tests for /<locale>/terms and /<locale>/privacy.
//
// Approach: the pages are server components that call `getTranslations`
// from `next-intl/server`. In the vitest environment there is no Next
// request context, so we mock `next-intl/server` to resolve translations
// directly out of the static JSON catalogs from `@reeltor/i18n`. The
// real catalog content is the input — if a key is missing from any
// locale, the test will surface it.
//
// We also stub `LocaleSwitcher` and `@/i18n/navigation` so we don't
// drag client-only translation hooks (`useTranslations`) into the
// server-rendered tree.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import enMessages from '@reeltor/i18n/messages/en.json' with { type: 'json' };
import esARMessages from '@reeltor/i18n/messages/es-AR.json' with { type: 'json' };
import ptBRMessages from '@reeltor/i18n/messages/pt-BR.json' with { type: 'json' };

type AnyMessages = Record<string, unknown>;

const CATALOGS: Record<string, AnyMessages> = {
  en: enMessages as AnyMessages,
  'es-AR': esARMessages as AnyMessages,
  'pt-BR': ptBRMessages as AnyMessages,
};

function resolve(messages: AnyMessages, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, segment) => {
    if (acc && typeof acc === 'object' && segment in (acc as Record<string, unknown>)) {
      return (acc as Record<string, unknown>)[segment];
    }
    return undefined;
  }, messages);
}

vi.mock('next-intl/server', () => ({
  setRequestLocale: vi.fn(),
  getTranslations: async ({ locale, namespace }: { locale: string; namespace?: string }) => {
    const catalog = CATALOGS[locale];
    if (!catalog) throw new Error(`unknown test locale ${locale}`);
    return (key: string, values?: Record<string, unknown>) => {
      const fullKey = namespace ? `${namespace}.${key}` : key;
      const value = resolve(catalog, fullKey);
      if (typeof value !== 'string') {
        throw new Error(`missing translation key ${fullKey} for locale ${locale}`);
      }
      if (!values) return value;
      return value.replace(/\{(\w+)\}/g, (_, k: string) =>
        values[k] !== undefined ? String(values[k]) : `{${k}}`,
      );
    };
  },
}));

vi.mock('@/lib/instance-config', () => ({
  getInstanceConfig: vi.fn(async () => ({
    productName: 'Realtor',
    companyName: null,
    legalEntity: null,
    logoUrl: null,
    brandColor: null,
    supportEmail: null,
    securityEmail: null,
    legalTermsUrl: null,
    legalPrivacyUrl: null,
    primaryAgent: null,
    appUrl: 'http://localhost:3000',
    registrationMode: 'invite' as const,
    needsSetup: false,
    authProviders: { credentials: true as const, google: false, email: false },
    captcha: { provider: 'none' as const },
    capabilities: {
      ai: false,
      videoEngine: 'slideshow' as const,
      tts: 'none' as const,
      messaging: { web: true as const, telegram: false, whatsapp: 'disabled' as const },
    },
  })),
}));

vi.mock('@/lib/client-session-status', () => ({
  fetchSignedInStatus: vi.fn(async () => false),
}));

// LocaleSwitcher is a client component that pulls in `useTranslations`
// and the next-intl navigation hooks. Stub it out — the test cares about
// the page content + chrome links, not the inline switcher.
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
  usePathname: () => '/terms',
  useRouter: () => ({
    replace: vi.fn(),
    push: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    refresh: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

vi.mock(
  '../src/app/[locale]/app/_components/locale-switcher',
  () => ({
    LocaleSwitcher: () => <div data-testid="locale-switcher-stub" />,
  }),
);

// Import AFTER the mocks. Both files default-export an async server
// component; we `await` the call inside each test to obtain the
// React element tree.
import TermsPage from '../src/app/[locale]/(marketing)/terms/page';
import PrivacyPage from '../src/app/[locale]/(marketing)/privacy/page';

afterEach(() => {
  cleanup();
});

const LOCALES = ['en', 'es-AR', 'pt-BR'] as const;
type TestLocale = (typeof LOCALES)[number];

describe('Legal pages — terms', () => {
  for (const locale of LOCALES) {
    it(`renders /${locale}/terms with the locale-specific h1`, async () => {
      const element = await TermsPage({ params: Promise.resolve({ locale }) });
      const { container } = render(element);
      const h1 = container.querySelector('h1');
      expect(h1, `h1 must render for ${locale}`).not.toBeNull();
      const expected = resolve(CATALOGS[locale as TestLocale], 'legal.terms.h1');
      expect(h1?.textContent).toBe(expected);
    });
  }

  it('always emits the Last updated marker', async () => {
    const element = await TermsPage({ params: Promise.resolve({ locale: 'en' }) });
    const { container } = render(element);
    expect(container.textContent).toContain('Last updated: 2026-07-30');
  });
});

describe('Legal pages — privacy', () => {
  for (const locale of LOCALES) {
    it(`renders /${locale}/privacy with the locale-specific h1`, async () => {
      const element = await PrivacyPage({ params: Promise.resolve({ locale }) });
      const { container } = render(element);
      const h1 = container.querySelector('h1');
      expect(h1, `h1 must render for ${locale}`).not.toBeNull();
      const expected = resolve(CATALOGS[locale as TestLocale], 'legal.privacy.h1');
      expect(h1?.textContent).toBe(expected);
    });
  }

  it('lists optional self-hosted sub-processors and omits removed SaaS vendors', async () => {
    for (const locale of LOCALES) {
      const element = await PrivacyPage({ params: Promise.resolve({ locale }) });
      const { container } = render(element);
      for (const vendor of ['Google', 'S3/R2/MinIO', 'Resend', 'R2', 'Veo', 'ElevenLabs', 'OpenRouter']) {
        expect(
          container.textContent,
          `${vendor} must appear on privacy page in ${locale}`,
        ).toContain(vendor);
      }
      expect(container.textContent, `Stripe must not appear on privacy page in ${locale}`).not.toContain('Stripe');
      expect(container.textContent, `Kapso must not appear on privacy page in ${locale}`).not.toContain('Kapso');
      cleanup();
    }
  });

  it('includes the AI-processing legal basis note with the opt-out keyword', async () => {
    const optOutWord: Record<string, string> = { en: 'STOP', 'es-AR': 'BAJA', 'pt-BR': 'SAIR' };
    for (const locale of LOCALES) {
      const element = await PrivacyPage({ params: Promise.resolve({ locale }) });
      const { container } = render(element);
      expect(
        container.textContent,
        `AI processing note must appear in ${locale}`,
      ).toContain(optOutWord[locale]);
      cleanup();
    }
  });
});

describe('Legal pages — footer links', () => {
  it('terms page links to /<locale>/privacy in its footer', async () => {
    const element = await TermsPage({ params: Promise.resolve({ locale: 'en' }) });
    const { container } = render(element);
    const links = Array.from(container.querySelectorAll('a[href="/en/privacy"]'));
    expect(links.length, 'at least one /en/privacy link in chrome').toBeGreaterThan(0);
  });

  it('privacy page links to /<locale>/terms in its footer', async () => {
    const element = await PrivacyPage({ params: Promise.resolve({ locale: 'pt-BR' }) });
    const { container } = render(element);
    const links = Array.from(container.querySelectorAll('a[href="/pt-BR/terms"]'));
    expect(links.length, 'at least one /pt-BR/terms link in chrome').toBeGreaterThan(0);
  });
});

describe('Legal pages — brand chrome', () => {
  it('renders the Realtor mark in both the nav and footer', async () => {
    const element = await TermsPage({ params: Promise.resolve({ locale: 'en' }) });
    const { container } = render(element);

    const brandMarks = Array.from(
      container.querySelectorAll('img[src="/brand/reeltor-mark.svg"]'),
    );

    expect(brandMarks, 'nav + footer should both include the brand mark').toHaveLength(2);
    for (const mark of brandMarks) {
      expect(mark.getAttribute('alt')).toBe('');
      expect(mark.getAttribute('aria-hidden')).toBe('true');
    }
  });
});

// @vitest-environment happy-dom
/**
 * Task 16 (UX1): NextAuth redirects failures to /sign-in?error=<code>, but the
 * sign-in page used to ignore the param. Expired magic links (error=Verification)
 * must show a localized alert above the form.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import enMessages from '@reeltor/i18n/messages/en.json' with { type: 'json' };
import esARMessages from '@reeltor/i18n/messages/es-AR.json' with { type: 'json' };

type AnyMessages = Record<string, unknown>;

const CATALOGS: Record<string, AnyMessages> = {
  en: enMessages as AnyMessages,
  'es-AR': esARMessages as AnyMessages,
};

function resolve(messages: AnyMessages, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, segment) => {
    if (acc && typeof acc === 'object' && segment in (acc as Record<string, unknown>)) {
      return (acc as Record<string, unknown>)[segment];
    }
    return undefined;
  }, messages);
}

vi.mock('next-intl', () => ({
  useTranslations: (namespace?: string) => (key: string, values?: Record<string, unknown>) => {
    const fullKey = namespace ? `${namespace}.${key}` : key;
    const value = resolve(CATALOGS.en, fullKey);
    if (typeof value !== 'string') return fullKey;
    if (!values) return value;
    return value.replace(/\{(\w+)\}/g, (_, k: string) =>
      values[k] !== undefined ? String(values[k]) : `{${k}}`,
    );
  },
}));

vi.mock('next-intl/server', () => ({
  setRequestLocale: vi.fn(),
  getTranslations: async ({
    locale,
    namespace,
  }: {
    locale: string;
    namespace?: string;
  }) => {
    const catalog = CATALOGS[locale] ?? CATALOGS.en;
    const t = (key: string, values?: Record<string, unknown>) => {
      const fullKey = namespace ? `${namespace}.${key}` : key;
      const value = resolve(catalog, fullKey);
      if (typeof value !== 'string') {
        throw new Error(`missing translation key ${fullKey}`);
      }
      if (!values) return value;
      return value.replace(/\{(\w+)\}/g, (_, k: string) =>
        values[k] !== undefined ? String(values[k]) : `{${k}}`,
      );
    };
    t.rich = (
      key: string,
      tags: Record<string, (chunks: React.ReactNode) => React.ReactNode>,
    ) => {
      const template = t(key);
      return template.replace(/<\/?(\w+)>/g, (_, tag: string) =>
        tags[tag] ? '' : '',
      );
    };
    return t;
  },
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    className,
  }: {
    href: string;
    children: React.ReactNode;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

vi.mock('next-auth/react', () => ({
  signIn: vi.fn(),
}));

vi.mock('@/auth', () => ({
  signIn: vi.fn(),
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

vi.mock('../src/app/[locale]/(auth)/_components/submit-button', () => ({
  SubmitButton: ({
    children,
    className,
  }: {
    children: React.ReactNode;
    className?: string;
    pendingLabel?: string;
  }) => (
    <button type="submit" className={className}>
      {children}
    </button>
  ),
}));

// Import AFTER mocks. AuthForm is an async server component — call + await it
// to get a renderable element tree.
import { AuthForm } from '../src/app/[locale]/(auth)/_components/auth-form';
import SignInPage from '../src/app/[locale]/(auth)/sign-in/[[...sign-in]]/page';
import SignUpPage from '../src/app/[locale]/(auth)/sign-up/[[...sign-up]]/page';

afterEach(() => {
  cleanup();
});

const enError = (enMessages as { auth: { error: Record<string, string> } }).auth
  .error;
const esError = (esARMessages as { auth: { error: Record<string, string> } })
  .auth.error;

describe('auth error surfacing (Task 16)', () => {
  it('renders a role=alert with localized Verification copy', async () => {
    const element = await AuthForm({
      locale: 'en',
      mode: 'sign-in',
      error: 'Verification',
    });
    render(element);

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(enError.Verification);
  });

  it('maps unknown error codes to auth.error.Default', async () => {
    const element = await AuthForm({
      locale: 'en',
      mode: 'sign-in',
      error: 'SomeUnknownCode',
    });
    render(element);

    expect(screen.getByRole('alert').textContent).toBe(enError.Default);
  });

  it('uses es-AR Verification copy (voseo) when locale is es-AR', async () => {
    const element = await AuthForm({
      locale: 'es-AR',
      mode: 'sign-in',
      error: 'Verification',
    });
    render(element);

    expect(screen.getByRole('alert').textContent).toBe(esError.Verification);
    expect(esError.Verification).toMatch(/Pedí|venció|usó/);
  });

  it('surfaces AccessDenied on sign-up mode', async () => {
    const element = await AuthForm({
      locale: 'en',
      mode: 'sign-up',
      error: 'AccessDenied',
    });
    render(element);

    expect(screen.getByRole('alert').textContent).toBe(enError.AccessDenied);
  });

  it('does not render an alert when no error is present', async () => {
    const element = await AuthForm({
      locale: 'en',
      mode: 'sign-in',
    });
    render(element);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('sign-in page forwards searchParams.error to AuthForm', async () => {
    const element = await SignInPage({
      params: Promise.resolve({ locale: 'en' }),
      searchParams: Promise.resolve({ error: 'Verification' }),
    });
    // SignInPage returns <AuthForm error="Verification" … />
    expect(element.props.error).toBe('Verification');
    expect(element.props.mode).toBe('sign-in');
  });

  it('sign-up page forwards searchParams.error to AuthForm', async () => {
    const element = await SignUpPage({
      params: Promise.resolve({ locale: 'en' }),
      searchParams: Promise.resolve({ error: 'Configuration' }),
    });
    // SignUpPage returns <AuthForm mode="sign-up" error="Configuration" … />
    expect(element.props.error).toBe('Configuration');
    expect(element.props.mode).toBe('sign-up');
  });
});

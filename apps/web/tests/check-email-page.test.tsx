// @vitest-environment happy-dom
/**
 * Task 17 (UX2): branded, localized "check your email" page that Auth.js
 * redirects magic-link submits to via pages.verifyRequest.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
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
  getTranslations: async ({
    locale,
    namespace,
  }: {
    locale: string;
    namespace?: string;
  }) => {
    const catalog = CATALOGS[locale] ?? CATALOGS.en;
    return (key: string) => {
      const fullKey = namespace ? `${namespace}.${key}` : key;
      const value = resolve(catalog, fullKey);
      if (typeof value !== 'string') {
        throw new Error(`missing translation key ${fullKey}`);
      }
      return value;
    };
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

import CheckEmailPage, {
  generateMetadata,
} from '../src/app/[locale]/(auth)/sign-in/check-email/page';

afterEach(() => {
  cleanup();
});

const LOCALES = ['en', 'es-AR', 'pt-BR'] as const;

describe('check-email page (Task 17)', () => {
  for (const locale of LOCALES) {
    it(`renders localized title/body/resendHint for ${locale}`, async () => {
      const catalog = CATALOGS[locale];
      const expected = resolve(catalog, 'auth.checkEmail') as {
        title: string;
        body: string;
        resendHint: string;
      };

      const element = await CheckEmailPage({
        params: Promise.resolve({ locale }),
      });
      render(element);

      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
        expected.title,
      );
      expect(screen.getByText(expected.body)).toBeTruthy();
      expect(screen.getByText(expected.resendHint)).toBeTruthy();

      const back = screen.getByRole('link');
      expect(back.getAttribute('href')).toBe(`/${locale}/sign-in`);
    });
  }

  it('es-AR uses voseo in body/resendHint', async () => {
    const expected = resolve(CATALOGS['es-AR'], 'auth.checkEmail') as {
      body: string;
      resendHint: string;
    };
    expect(expected.body).toMatch(/Te enviamos|Abrilo|inici/);
    expect(expected.resendHint).toMatch(/Revisá|volvé|pedí/);
  });

  it('generateMetadata uses the localized title', async () => {
    const md = await generateMetadata({
      params: Promise.resolve({ locale: 'en' }),
    });
    expect(md.title).toBe(
      (enMessages as { auth: { checkEmail: { title: string } } }).auth
        .checkEmail.title,
    );
  });
});

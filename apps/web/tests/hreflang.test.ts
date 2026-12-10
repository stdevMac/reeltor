/**
 * Step 1 — hreflang reciprocity regression tests.
 *
 * buildLocaleAlternates must, for every page path and every current locale:
 *   • return `languages` with exactly the expected locale keys + x-default
 *   • produce absolute https:// URLs on a single consistent host
 *   • point x-default at the es-AR (default) URL
 *   • point canonical at the current locale's own URL (self-referencing per-locale canonical)
 *
 * The env mock pins APP_URL to https://example.com so host assertions are deterministic.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';

// @/env is parsed at module load time — mock it before importing buildLocaleAlternates.
vi.mock('@/env', () => ({
  env: {
    APP_URL: 'https://example.com',
  },
}));

// buildLocaleAlternates reads env.APP_URL via publicHostName() which falls back to
// NEXT_PUBLIC_PUBLIC_HOST; make the env var absent so we control the host via APP_URL.
beforeAll(() => {
  delete (process.env as Record<string, string | undefined>).NEXT_PUBLIC_PUBLIC_HOST;
});

import { buildLocaleAlternates } from '../src/lib/public-url';

const EXPECTED_HOST = 'example.com';
const DEFAULT_LOCALE = 'es-AR';
const LOCALES = ['es-AR', 'en', 'pt-BR'] as const;
const EXPECTED_KEYS = [...LOCALES, 'x-default'];

// Representative paths — covers marketing, legal, profile, listing, video surfaces.
const REPRESENTATIVE_PATHS = [
  '/pricing',
  '/compare',
  '/about',
  '/terms',
  '/privacy',
  '/p/abc',
  '/u/jane',
  '/v/vid9',
  '/u/jane/listings/x',
];

describe('buildLocaleAlternates — hreflang reciprocity invariants', () => {
  for (const path of REPRESENTATIVE_PATHS) {
    describe(`path: ${path}`, () => {
      for (const locale of LOCALES) {
        it(`locale ${locale}: languages keys, absolute URLs, single host, x-default, self-referencing canonical`, () => {
          const result = buildLocaleAlternates(locale, path);

          // 1. languages map must have exactly the four expected keys.
          expect(Object.keys(result.languages).sort()).toEqual(
            EXPECTED_KEYS.slice().sort(),
          );

          // 2. Every language value must be an absolute https:// URL on EXPECTED_HOST.
          for (const [key, url] of Object.entries(result.languages)) {
            expect(url, `languages['${key}'] should be https://`).toMatch(
              /^https:\/\//,
            );
            const parsed = new URL(url);
            expect(parsed.hostname, `languages['${key}'] should use ${EXPECTED_HOST}`).toBe(
              EXPECTED_HOST,
            );
          }

          // 3. All language values must resolve to the same host (internal consistency).
          const hosts = Object.values(result.languages).map((url) => new URL(url).hostname);
          const uniqueHosts = [...new Set(hosts)];
          expect(uniqueHosts).toHaveLength(1);

          // 4. x-default must equal the es-AR URL (default locale).
          expect(result.languages['x-default']).toBe(
            result.languages[DEFAULT_LOCALE],
          );

          // 5. x-default must be the exact es-AR absolute URL.
          expect(result.languages['x-default']).toBe(
            `https://${EXPECTED_HOST}/${DEFAULT_LOCALE}${path}`,
          );

          // 6. canonical must equal the current locale's URL (self-referencing).
          expect(result.canonical).toBe(result.languages[locale]);
          expect(result.canonical).toBe(
            `https://${EXPECTED_HOST}/${locale}${path}`,
          );

          // 7. Every locale's absolute URL must include the correct locale prefix in the path.
          for (const loc of LOCALES) {
            expect(result.languages[loc]).toBe(
              `https://${EXPECTED_HOST}/${loc}${path}`,
            );
          }
        });
      }
    });
  }

  it('falls back to defaultLocale canonical for an unknown locale', () => {
    const result = buildLocaleAlternates('zh-CN', '/pricing');
    // Unknown locale → canonical falls back to defaultLocale URL.
    expect(result.canonical).toBe(
      `https://${EXPECTED_HOST}/${DEFAULT_LOCALE}/pricing`,
    );
    // languages map is still complete with all four keys.
    expect(Object.keys(result.languages).sort()).toEqual(EXPECTED_KEYS.slice().sort());
  });
});

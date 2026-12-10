import { describe, expect, it } from 'vitest';
import { HELP_SLUGS, HELP_SURFACES } from './types';
import { EN_HELP } from './en';
import { ES_AR_HELP } from './es-AR';
import { PT_BR_HELP } from './pt-BR';
import { getHelpArticle, getHelpArticles, helpHref } from './index';

// Mirrors packages/i18n/tests/catalog-completeness.test.ts: flatten every
// catalog to a sorted key list and compare sets. Difference from that helper:
// arrays are walked by index (like packages/i18n/tests/no-dashes.test.ts does)
// so a locale cannot silently drop a section.
type Json = unknown;

function flattenKeys(obj: Json, prefix = ''): string[] {
  if (obj === null || typeof obj !== 'object') return [prefix];
  if (Array.isArray(obj)) {
    return obj.flatMap((value, index) => flattenKeys(value, `${prefix}[${index}]`));
  }
  return Object.entries(obj)
    .flatMap(([key, value]) => flattenKeys(value, prefix ? `${prefix}.${key}` : key))
    .sort();
}

// Same ban as packages/i18n/tests/no-dashes.test.ts. Help articles are
// user-facing copy that does not live in the message catalogs, so the i18n
// guard cannot see them; carry the rule here.
const BANNED_DASHES = /[–—]/;

const CATALOGS = [
  ['en', EN_HELP],
  ['es-AR', ES_AR_HELP],
  ['pt-BR', PT_BR_HELP],
] as const;

describe('help catalog parity', () => {
  const enKeys = flattenKeys(EN_HELP);

  it('en catalog covers every declared slug', () => {
    expect(Object.keys(EN_HELP).sort()).toEqual([...HELP_SLUGS].sort());
  });

  it('es-AR has the same keys as en', () => {
    expect(flattenKeys(ES_AR_HELP)).toEqual(enKeys);
  });

  it('pt-BR has the same keys as en', () => {
    expect(flattenKeys(PT_BR_HELP)).toEqual(enKeys);
  });

  it('no empty strings anywhere', () => {
    for (const [locale, catalog] of CATALOGS) {
      for (const key of flattenKeys(catalog)) {
        const value = key
          .replace(/\[(\d+)\]/g, '.$1')
          .split('.')
          .reduce<unknown>((acc, part) => (acc as Record<string, unknown>)?.[part], catalog);
        if (typeof value !== 'string') continue;
        expect(value.trim().length, `${locale}: empty at ${key}`).toBeGreaterThan(0);
      }
    }
  });

  it('no em/en dashes in any locale', () => {
    for (const [locale, catalog] of CATALOGS) {
      const bad = JSON.stringify(catalog)
        .split('')
        .filter((ch) => BANNED_DASHES.test(ch));
      expect(bad, `${locale} contains a banned dash`).toEqual([]);
    }
  });

  it('slug and surface fields agree across locales', () => {
    for (const slug of HELP_SLUGS) {
      const en = EN_HELP[slug];
      expect(ES_AR_HELP[slug].slug).toBe(en.slug);
      expect(PT_BR_HELP[slug].slug).toBe(en.slug);
      expect(ES_AR_HELP[slug].surface).toBe(en.surface);
      expect(PT_BR_HELP[slug].surface).toBe(en.surface);
      expect(HELP_SURFACES).toContain(en.surface);
    }
  });

  it('every related slug resolves', () => {
    for (const [, catalog] of CATALOGS) {
      for (const slug of HELP_SLUGS) {
        for (const related of catalog[slug].related) {
          expect(HELP_SLUGS).toContain(related);
          expect(related).not.toBe(slug);
        }
      }
    }
  });

  it('titles are actually translated, not copied from en', () => {
    for (const slug of HELP_SLUGS) {
      expect(ES_AR_HELP[slug].title).not.toBe(EN_HELP[slug].title);
      expect(PT_BR_HELP[slug].title).not.toBe(EN_HELP[slug].title);
      expect(PT_BR_HELP[slug].title).not.toBe(ES_AR_HELP[slug].title);
    }
  });
});

describe('help lookup', () => {
  it('getHelpArticles returns the catalog for a known locale', () => {
    expect(getHelpArticles('pt-BR')['import-a-listing'].slug).toBe('import-a-listing');
  });

  it('unknown locale falls back to the default locale catalog', () => {
    expect(getHelpArticles('fr')).toBe(getHelpArticles('es-AR'));
  });

  it('getHelpArticle returns null for an unknown slug', () => {
    expect(getHelpArticle('en', 'nope')).toBeNull();
    expect(getHelpArticle('en', 'connect-whatsapp')?.slug).toBe('connect-whatsapp');
  });

  it('helpHref is locale prefixed', () => {
    expect(helpHref('pt-BR', 'how-the-ai-escalates')).toBe('/pt-BR/help/how-the-ai-escalates');
  });
});

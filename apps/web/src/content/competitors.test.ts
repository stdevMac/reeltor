// apps/web/src/content/competitors.test.ts
import { describe, expect, it } from 'vitest';
import { MARKET_CODES } from '@reeltor/listings';
import { locales } from '@reeltor/i18n';
import {
  COMPARISON_CAPABILITIES,
  COMPETITORS,
  REALTOR_CAPABILITIES,
  competitorBySlug,
  competitorsForMarket,
  type LocalizedText,
} from './competitors';

function localizedValues(entry: unknown, path: string, out: string[]): void {
  if (entry === null || typeof entry !== 'object') return;
  const record = entry as Record<string, unknown>;
  const isLocalized = locales.every((l) => typeof record[l] === 'string');
  if (isLocalized) {
    for (const l of locales) out.push(`${path}.${l}=${record[l] as string}`);
    return;
  }
  for (const [key, value] of Object.entries(record)) {
    localizedValues(value, `${path}.${key}`, out);
  }
}

describe('competitor registry shape', () => {
  it('has unique kebab-case slugs', () => {
    const slugs = COMPETITORS.map((c) => c.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const slug of slugs) expect(slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it('declares only real market codes, at least one each', () => {
    for (const c of COMPETITORS) {
      expect(c.markets.length).toBeGreaterThan(0);
      for (const m of c.markets) expect(MARKET_CODES).toContain(m);
    }
  });

  it('answers every capability for every competitor and for Realtor', () => {
    for (const capability of COMPARISON_CAPABILITIES) {
      expect(REALTOR_CAPABILITIES[capability]).toBeDefined();
      for (const c of COMPETITORS) expect(c.capabilities[capability]).toBeDefined();
    }
  });
});

describe('honesty invariants', () => {
  it('names at least one thing every competitor does better than Realtor', () => {
    for (const c of COMPETITORS) {
      const better = COMPARISON_CAPABILITIES.filter(
        (cap) => REALTOR_CAPABILITIES[cap] === 'no' && c.capabilities[cap] !== 'no',
      );
      expect(better.length, `${c.slug} claims no competitor strength`).toBeGreaterThan(0);
      expect(c.competitorAdvantages.length).toBeGreaterThan(0);
    }
  });

  it('cites a source and an observation date for every pricing claim', () => {
    for (const c of COMPETITORS) {
      expect(c.pricing.sourceUrl).toMatch(/^https:\/\//);
      expect(c.pricing.observedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      if (c.pricing.kind === 'published') {
        expect(Object.keys(c.pricing.display as LocalizedText)).toEqual([...locales]);
      }
    }
  });

  it('refuses trama.so, which is a tourism AI and not a real-estate competitor', () => {
    for (const c of COMPETITORS) {
      expect(c.slug).not.toContain('trama');
      expect(c.name.toLowerCase()).not.toContain('trama');
    }
  });
});

describe('locale and copy invariants', () => {
  it('carries every locale, non-empty, with no banned dashes', () => {
    const values: string[] = [];
    for (const c of COMPETITORS) localizedValues(c, c.slug, values);
    expect(values.length).toBeGreaterThan(0);
    for (const value of values) {
      const text = value.slice(value.indexOf('=') + 1);
      expect(text.trim().length, value).toBeGreaterThan(0);
      expect(/[–—]/.test(text), value).toBe(false);
    }
  });
});

describe('market scoping', () => {
  it('returns the Argentine set for an AR visitor', () => {
    expect(competitorsForMarket('AR').map((c) => c.slug)).toContain('tokko-broker');
  });

  it('returns nothing, and does not throw, for a market with no entries yet', () => {
    expect(competitorsForMarket('UAE')).toEqual([]);
  });

  it('resolves a slug and returns null for an unknown one', () => {
    expect(competitorBySlug('tokko-broker')?.name).toBe('Tokko Broker');
    expect(competitorBySlug('nope')).toBeNull();
  });
});

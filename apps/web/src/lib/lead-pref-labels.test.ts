import { describe, expect, it } from 'vitest';
import { localizePrefValue, safeT, slugifyPrefValue } from './lead-pref-labels';

describe('slugifyPrefValue', () => {
  it('turns spaced and dashed LLM output into a catalog key', () => {
    expect(slugifyPrefValue('60 days')).toBe('60_days');
    expect(slugifyPrefValue('30-days')).toBe('30_days');
  });
});

describe('safeT', () => {
  it('returns the catalog value when the key exists', () => {
    const t = Object.assign((k: string) => (k === 'timeline.60_dias' ? 'En 60 días' : k), {
      has: (k: string) => k === 'timeline.60_dias',
    });
    expect(safeT(t, 'timeline.60_dias', '60_dias')).toBe('En 60 días');
  });

  it('humanizes a missing key instead of echoing the dotted path', () => {
    const t = Object.assign((k: string) => k, { has: () => false });
    expect(safeT(t, 'timeline.60_dias', '60_dias')).toBe('60 dias');
  });
});

describe('localizePrefValue', () => {
  it('slugifies then looks up the catalog', () => {
    const t = Object.assign((k: string) => (k === 'timeline.60_dias' ? 'En 60 días' : k), {
      has: (k: string) => k === 'timeline.60_dias',
    });
    expect(localizePrefValue(t, 'timeline', '60_dias')).toBe('En 60 días');
    expect(localizePrefValue(t, 'timeline', '60 dias')).toBe('En 60 días');
  });
});

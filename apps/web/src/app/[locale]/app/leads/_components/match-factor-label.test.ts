import { describe, expect, it } from 'vitest';
import { matchFactorDisplay } from './match-factor-label';

const zero = { budget: 0, beds: 0, baths: 0, neighborhood: 0, recency: 0, qualified: 0 };

describe('matchFactorDisplay', () => {
  it('weak band -> no line at all (never "strong match" on a 14/100)', () => {
    expect(matchFactorDisplay(14, zero)).toEqual({ kind: 'none' });
  });
  it('non-weak + no dominant factor -> broad-match copy', () => {
    expect(matchFactorDisplay(45, zero)).toEqual({ kind: 'broad' });
  });
  it('non-weak + dominant factor -> strong-match copy with that factor', () => {
    expect(matchFactorDisplay(72, { ...zero, budget: 30 })).toEqual({ kind: 'factor', factor: 'budget' });
  });
});

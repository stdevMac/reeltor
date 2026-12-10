import { describe, it, expect } from 'vitest';
import { parseBrlAmountCents } from '../../src/scrapers/br-format';

describe('parseBrlAmountCents', () => {
  it('reads Brazilian notation: dot is thousands, comma is decimal', () => {
    expect(parseBrlAmountCents('R$ 1.234.567,89')).toBe(123456789);
    expect(parseBrlAmountCents('850.000')).toBe(85000000);
    expect(parseBrlAmountCents('600')).toBe(60000);
    expect(parseBrlAmountCents('1.200,50')).toBe(120050);
  });

  it('accepts a plain numeric string from an embedded JSON field', () => {
    expect(parseBrlAmountCents('850000')).toBe(85000000);
    expect(parseBrlAmountCents(850000)).toBe(85000000);
  });

  it('returns undefined for junk, zero and negatives', () => {
    expect(parseBrlAmountCents('Sob consulta')).toBeUndefined();
    expect(parseBrlAmountCents('')).toBeUndefined();
    expect(parseBrlAmountCents(undefined)).toBeUndefined();
    expect(parseBrlAmountCents('0')).toBeUndefined();
    expect(parseBrlAmountCents('-5')).toBeUndefined();
  });
});

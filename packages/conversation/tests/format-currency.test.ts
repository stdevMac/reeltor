import { describe, expect, it } from 'vitest';
import { formatListingPrice, formatFee } from '../src/format-currency';

describe('formatListingPrice', () => {
  it('returns a locale-formatted price for USD / es-AR (period thousands separator)', () => {
    const out = formatListingPrice(28_000_000, 'USD', 'es-AR');
    expect(out).toContain('USD');
    expect(out).toContain('280.000');
  });

  it('returns a locale-formatted price for USD / en (comma thousands separator)', () => {
    const out = formatListingPrice(28_000_000, 'USD', 'en');
    expect(out).toContain('USD');
    expect(out).toContain('280,000');
  });

  it('preserves the explicit currency code (does not render a symbol)', () => {
    const out = formatListingPrice(15_000_000_00, 'ARS', 'es-AR');
    expect(out).toContain('ARS');
    expect(out).not.toContain('US$');
  });

  it('falls back gracefully for an unknown currency code without throwing', () => {
    const out = formatListingPrice(10000, 'FUNBUCKS', 'en');
    expect(out).toBe('FUNBUCKS 100');
  });
});

describe('formatFee — localized cadence suffix (FIX 10)', () => {
  it('uses /mes and /año for es-AR', () => {
    expect(formatFee(150000, 'ARS', 'monthly', 'es-AR')).toBe('ARS 1.500/mes');
    expect(formatFee(150000, 'ARS', 'annual', 'es-AR')).toBe('ARS 1.500/año');
  });

  it('uses /mês and /ano for pt-BR', () => {
    expect(formatFee(50000, 'BRL', 'monthly', 'pt-BR')).toBe('BRL 500/mês');
    expect(formatFee(50000, 'BRL', 'annual', 'pt-BR')).toBe('BRL 500/ano');
  });

  it('uses /mo and /yr for en', () => {
    expect(formatFee(100000, 'USD', 'monthly', 'en')).toBe('USD 1,000/mo');
    expect(formatFee(100000, 'USD', 'annual', 'en')).toBe('USD 1,000/yr');
  });

  it('defaults to the English suffix for an unknown locale prefix', () => {
    // Digit grouping follows the locale (Intl); only the cadence suffix is
    // governed by FIX 10, so assert just the suffix here.
    expect(formatFee(100000, 'USD', 'monthly', 'fr')).toMatch(/\/mo$/);
    expect(formatFee(100000, 'USD', 'annual', 'fr')).toMatch(/\/yr$/);
  });
});

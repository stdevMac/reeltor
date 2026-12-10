import { describe, expect, it } from 'vitest';
import { formatMoney } from './money';

describe('formatMoney', () => {
  it('scales cents to whole units and prefixes the currency code', () => {
    expect(formatMoney(120000, 'USD', 'en')).toBe('USD 1,200');
  });
  it('groups digits by locale', () => {
    expect(formatMoney(28000000, 'USD', 'es-AR')).toBe('USD 280.000');
  });
  it('handles ARS expensas without the price bug', () => {
    expect(formatMoney(546000, 'ARS', 'es-AR')).toBe('ARS 5.460');
  });
  it('falls back gracefully on a bad locale', () => {
    expect(formatMoney(100000, 'BRL', 'not-a-locale')).toMatch(/^BRL /);
  });
});

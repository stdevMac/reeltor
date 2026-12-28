import { describe, expect, it } from 'vitest';
import { formatPostPrice } from './price';

describe('formatPostPrice', () => {
  it('formats cents into a grouped currency string', () => {
    expect(formatPostPrice(45000000n, 'USD')).toBe('$450,000');
  });
  it('returns undefined when price is missing', () => {
    expect(formatPostPrice(null, 'USD')).toBeUndefined();
  });

  it('groups digits per locale', () => {
    // \u00A0 = the non-breaking space Intl emits between "US$" and the number.
    expect(formatPostPrice(45000000n, 'USD', 'es-AR')).toBe('US$\u00A0450.000');
    expect(formatPostPrice(45000000n, 'USD', 'pt-BR')).toBe('US$\u00A0450.000');
  });

  it('defaults to en-US when no locale is given', () => {
    expect(formatPostPrice(45000000n, 'USD')).toBe('$450,000');
  });

  it('says that a rent is per month', () => {
    expect(formatPostPrice(1000000, 'AED', 'en-US', 'rent')).toMatch(/10,000\/mo$/);
    expect(formatPostPrice(1000000, 'BRL', 'pt-BR', 'rent')).toMatch(/10\.000\/mês$/);
    expect(formatPostPrice(1000000, 'USD', 'es-AR', 'rent')).toMatch(/10\.000\/mes$/);
    expect(formatPostPrice(1000000, 'USD', 'es-AR', 'sale')).toMatch(/10\.000$/);
  });
});

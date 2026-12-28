import { describe, it, expect } from 'vitest';
import {
  MARKET_PROFILES,
  MARKET_CODES,
  getMarketProfile,
  knownMarket,
  resolveMarket,
} from '../src/markets';

describe('knownMarket', () => {
  it("is the listing's, then the agent's, and never a guess", () => {
    expect(knownMarket('US', 'AR')).toBe('US');
    expect(knownMarket(null, 'BR')).toBe('BR');
    expect(knownMarket(null, undefined)).toBeNull();
    expect(knownMarket('XX', null)).toBeNull();
    expect(resolveMarket(null, null)).toBe('AR');
  });
});

describe('new markets', () => {
  it('MARKET_CODES includes the 7 markets', () =>
    expect(MARKET_CODES).toEqual(['AR', 'BR', 'UAE', 'US', 'MX', 'ES', 'UK']));

  it('MX m2/MXN', () => {
    const p = getMarketProfile('MX');
    expect(p.areaUnit).toBe('m2');
    expect(p.defaultCurrency).toBe('MXN');
    expect(p.fees.map((f) => f.key)).toContain('mantenimiento');
  });

  it('ES m2/EUR', () => {
    const p = getMarketProfile('ES');
    expect(p.areaUnit).toBe('m2');
    expect(p.defaultCurrency).toBe('EUR');
    expect(p.fees.map((f) => f.key)).toContain('comunidad');
  });

  it('UK sqft/GBP', () => {
    const p = getMarketProfile('UK');
    expect(p.areaUnit).toBe('sqft');
    expect(p.defaultCurrency).toBe('GBP');
    expect(p.fees.map((f) => f.key)).toContain('ground_rent');
  });
});

import { describe, expect, it } from 'vitest';
import { MARKET_PROFILES, resolveMarket, getMarketProfile } from './markets';

describe('market profiles', () => {
  it('AR has expensas in m² and allows USD+ARS pricing', () => {
    const ar = MARKET_PROFILES.AR;
    expect(ar.areaUnit).toBe('m2');
    expect(ar.priceCurrencies).toEqual(['USD', 'ARS']);
    expect(ar.fees.map((f) => f.key)).toEqual(['expensas']);
  });

  it('BR has condominio (monthly) + iptu (annual)', () => {
    expect(MARKET_PROFILES.BR.fees.map((f) => [f.key, f.cadence])).toEqual([
      ['condominio', 'monthly'],
      ['iptu', 'annual'],
    ]);
  });

  it('resolveMarket prefers listing market, then workspace, then the AR default', () => {
    expect(resolveMarket('BR', 'AR')).toBe('BR');
    expect(resolveMarket(null, 'AR')).toBe('AR');
    expect(resolveMarket(null, null)).toBe('AR');
  });

  it('getMarketProfile returns the AR default for unknown/absent codes', () => {
    expect(getMarketProfile('ZZ' as never).code).toBe('AR');
  });

  it('falls back to AR (product primary) when both markets are null', () => {
    expect(resolveMarket(null, null)).toBe('AR');
    expect(getMarketProfile(null).areaUnit).toBe('m2');
    expect(getMarketProfile(null).defaultCurrency).toBe('ARS');
  });
});

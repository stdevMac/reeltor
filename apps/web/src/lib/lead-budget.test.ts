import { describe, expect, it } from 'vitest';
import { budgetCurrencies, inCurrency, leadBudgetCurrency } from './lead-budget';

describe('lead budget currency', () => {
  it.each([
    [{}, 'BR', 'BRL'],
    [{}, 'AR', 'USD'],
    [{}, 'UAE', 'AED'],
    [{ budgetMaxUsd: 5 }, 'BR', 'USD'],
    [{ budgetCurrency: 'ars', budgetNativeMax: 5 }, 'AR', 'ARS'],
    [{ budgetCurrency: 'MXN' }, 'US', 'MXN'],
  ] as const)('%j in %s is %s', (prefs, market, currency) => {
    expect(leadBudgetCurrency(prefs, market)).toBe(currency);
  });

  it('moves the amounts, so only one currency has them', () => {
    const pesos = inCurrency({ beds: 2, budgetMaxUsd: 900 }, 'USD', 'ARS');
    expect(pesos).toEqual({ beds: 2, budgetCurrency: 'ARS', budgetNativeMax: 900 });
    expect(inCurrency(pesos, 'ARS', 'USD')).toEqual({
      beds: 2,
      budgetCurrency: 'USD',
      budgetMaxUsd: 900,
    });
  });

  it('offers the market currencies and the one in use', () => {
    expect(budgetCurrencies('BR', 'BRL')).toEqual(['BRL']);
    expect(budgetCurrencies('BR', 'USD')).toEqual(['BRL', 'USD']);
  });
});

import { describe, expect, it } from 'vitest';
import { leadBudgetCells } from './leads-csv';

describe('leadBudgetCells', () => {
  it('renders a native-currency range', () => {
    expect(
      leadBudgetCells({
        budgetCurrency: 'ARS',
        budgetNativeMin: 250_000_000,
        budgetNativeMax: 400_000_000,
      }),
    ).toEqual({ native: 'ARS 250000000 - 400000000', usd: '' });
  });

  it('renders a USD range', () => {
    expect(leadBudgetCells({ budgetMinUsd: 200_000, budgetMaxUsd: 350_000 })).toEqual({
      native: '',
      usd: 'USD 200000 - 350000',
    });
  });

  it('renders both when the buyer quoted native and we also hold USD', () => {
    expect(
      leadBudgetCells({
        budgetCurrency: 'BRL',
        budgetNativeMax: 900_000,
        budgetMaxUsd: 180_000,
      }),
    ).toEqual({ native: 'BRL <= 900000', usd: 'USD <= 180000' });
  });

  it('renders open-ended lower bounds', () => {
    expect(leadBudgetCells({ budgetMinUsd: 120_000 })).toEqual({
      native: '',
      usd: 'USD >= 120000',
    });
  });

  it('is empty when no budget was ever extracted', () => {
    expect(leadBudgetCells({})).toEqual({ native: '', usd: '' });
    expect(leadBudgetCells(null)).toEqual({ native: '', usd: '' });
  });

  it('ignores a native currency of USD so the same number is not printed twice', () => {
    expect(
      leadBudgetCells({ budgetCurrency: 'USD', budgetNativeMax: 300_000, budgetMaxUsd: 300_000 }),
    ).toEqual({ native: '', usd: 'USD <= 300000' });
  });

  it('ignores non-numeric junk in the preferences blob', () => {
    expect(
      leadBudgetCells({
        budgetCurrency: 'mxn',
        budgetNativeMin: '250000' as unknown as number,
        budgetNativeMax: Number.NaN,
        budgetMaxUsd: 15_000,
      }),
    ).toEqual({ native: '', usd: 'USD <= 15000' });
  });
});

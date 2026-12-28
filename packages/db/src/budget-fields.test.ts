import { expect, it } from 'vitest';
import { withBudgetOf } from './budget-fields';

it('takes the budget whole, and leaves the rest', () => {
  expect(
    withBudgetOf(
      { beds: 2, budgetCurrency: 'MXN', budgetNativeMax: 5 },
      { beds: 3, budgetCurrency: 'USD', budgetMaxUsd: 7, budgetSetByAgent: true },
    ),
  ).toEqual({ beds: 2, budgetCurrency: 'USD', budgetMaxUsd: 7, budgetSetByAgent: true });
});

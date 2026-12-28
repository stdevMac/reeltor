import { expect, it } from 'vitest';
import { parseLeadSearchQuery } from './leads';

it.each([
  ['hasta 250.000', 250_000],
  ['hasta USD 250.000', 250_000],
  ['até R$ 1.500.000', 1_500_000],
  ['under 250,000', 250_000],
  ['under 1.5m', 1_500_000],
  ['hasta 1,5m', 1_500_000],
  ['hasta 280k', 280_000],
])('reads the budget of "%s"', (typed, amount) => {
  const read = parseLeadSearchQuery(typed);
  expect(read.budgets.map((b) => b.amount)).toEqual([amount]);
  expect(read.textTokens).toEqual([]);
});

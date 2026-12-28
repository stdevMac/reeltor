import { expect, it } from 'vitest';
import { AMOUNT_PATTERN, parseAmount } from './typed-amount';

it.each([
  ['250000', 250_000],
  ['250.000', 250_000],
  ['250,000', 250_000],
  ['250 000', 250_000],
  ['1.500.000', 1_500_000],
  ['1.500.000,50', 1_500_000.5],
  ['$1,500,000.00', 1_500_000],
  ['R$ 850.000', 850_000],
  ['US$ 250.000 ', 250_000],
  ['1200.5', 1200.5],
  ['1200,05', 1200.05],
  ['0', 0],
])('%s', (typed, amount) => expect(parseAmount(typed)).toBe(amount));

it.each(['', 'abc', '-5', '250k', '1.5M', '1e5', '0x1F4', '1.500,000', '25.00.000', '1.2.3', '100 000 or 200 000'])(
  'does not guess %s',
  (typed) => expect(parseAmount(typed)).toBeNaN(),
);

it('is a pattern browsers accept', () => {
  expect(() => new RegExp(`^(?:${AMOUNT_PATTERN})$`, 'v')).not.toThrow();
});

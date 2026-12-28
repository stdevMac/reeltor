import { expect, it } from 'vitest';
import { buyerIsTold } from './buyer-reach';

const on = { web: true, telegram: true, whatsapp: 'cloud' } as unknown as Parameters<typeof buyerIsTold>[1];
const off = { web: true, telegram: false, whatsapp: 'disabled' } as unknown as Parameters<typeof buyerIsTold>[1];

it.each([
  ['web:abc', off, true],
  ['tg:12', on, true],
  ['tg:12', off, false],
  ['5491155550100@s.whatsapp.net', on, true],
  ['5491155550100@s.whatsapp.net', off, false],
  [null, on, false],
])('%s', (jid, channels, told) => {
  expect(buyerIsTold(jid, channels)).toBe(told);
});

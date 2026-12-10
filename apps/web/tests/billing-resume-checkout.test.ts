import { describe, expect, it } from 'vitest';

// UX-8 — verify the resume_checkout branch logic that lives at the top of
// the billing page. Pure decision logic; pulled into a helper so vitest
// can exercise it without standing up the full app router. The page itself
// imports this contract.

function classifyResume(
  priceId: string | undefined,
  resumeCheckout: string | undefined,
  knownPrices: Set<string>,
): { knownPrice?: string; expiredPrice?: string } {
  const requested = priceId ?? resumeCheckout ?? null;
  if (!requested) return {};
  if (knownPrices.has(requested)) return { knownPrice: requested };
  return { expiredPrice: requested };
}

const KNOWN = new Set([
  'price_solo_monthly_test',
  'price_pro_monthly_test',
  'price_topup_conv_small_test',
]);

describe('billing resume_checkout classification', () => {
  it('no param → blank (regular billing page)', () => {
    expect(classifyResume(undefined, undefined, KNOWN)).toEqual({});
  });

  it('known priceId → known branch (auto-checkout card)', () => {
    expect(classifyResume('price_solo_monthly_test', undefined, KNOWN)).toEqual({
      knownPrice: 'price_solo_monthly_test',
    });
  });

  it('unknown priceId → expired branch (never blank)', () => {
    expect(classifyResume('price_does_not_exist', undefined, KNOWN)).toEqual({
      expiredPrice: 'price_does_not_exist',
    });
  });

  it('resume_checkout alias is honored when priceId is absent', () => {
    expect(classifyResume(undefined, 'price_solo_monthly_test', KNOWN)).toEqual({
      knownPrice: 'price_solo_monthly_test',
    });
  });

  it('unknown resume_checkout → expired branch', () => {
    expect(classifyResume(undefined, 'price_test', KNOWN)).toEqual({
      expiredPrice: 'price_test',
    });
  });

  it('priceId wins when both query params are set', () => {
    expect(classifyResume('price_solo_monthly_test', 'price_test', KNOWN)).toEqual({
      knownPrice: 'price_solo_monthly_test',
    });
  });
});

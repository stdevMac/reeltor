/**
 * Deterministic phone → E.164 normalization, shared by every place a person
 * types a number (booking form, web chat, agent alerts, lead import).
 *
 * People type the same number many ways: local ("11 5555-4444"), with a trunk
 * prefix ("011 …", "07700 …"), or with the country code but no "+"
 * ("54 9 11 …", "1 305 …"). National length rules per market tell these apart.
 *
 * Returns null when the digits cannot be a number in that country: the caller
 * should show an "invalid phone" error, never guess.
 */

import type { MarketCode } from '@reeltor/listings';

interface NumberingPlan {
  dial: string;
  /** A national number without trunk prefix. */
  national: RegExp;
}

// Keyed off MarketCode so a future market added to MARKET_CODES without a plan
// here is a COMPILE error (rather than silently dropping the lead).
const PLANS: Record<MarketCode, NumberingPlan> = {
  // The leading 9 marks a mobile dialled from abroad.
  AR: { dial: '54', national: /^9?(?:11|[23]\d)\d{8}$/ },
  BR: { dial: '55', national: /^[1-9]\d{9,10}$/ },
  UAE: { dial: '971', national: /^[2-9]\d{7,8}$/ },
  US: { dial: '1', national: /^[2-9]\d{9}$/ },
  // The leading 1 is the retired mobile prefix WhatsApp still uses.
  MX: { dial: '52', national: /^1?[2-9]\d{9}$/ },
  ES: { dial: '34', national: /^[5-9]\d{8}$/ },
  UK: { dial: '44', national: /^[1-9]\d{8,9}$/ },
};

/** Argentine mobiles dialled locally: area code, then 15, then the number. */
const AR_LOCAL_MOBILE = /^(?:(11)15(\d{8})|([23]\d{2})15(\d{7})|([23]\d{3})15(\d{6}))$/;

function toE164(plan: NumberingPlan, rest: string): string | null {
  let national = rest.replace(/^0+/, '');
  if (plan === PLANS.AR) {
    national = national.replace(AR_LOCAL_MOBILE, '$1$2$3$4$5$6');
    // WhatsApp only reaches Argentine numbers written with the 9.
    if (/^(?:11|[23]\d)\d{8}$/.test(national)) national = `9${national}`;
  }
  return plan.national.test(national) ? `+${plan.dial}${national}` : null;
}

export function normalizePhoneE164(raw: string, market?: string | null): string | null {
  // "+44 (0)7700 …": the 0 is only dialled inside the country.
  let s = raw.trim().replace(/\(0\)/g, '').replace(/[^\d+]/g, '');
  if (s.startsWith('00')) s = `+${s.slice(2)}`;
  const digits = s.replace(/\D/g, '');

  if (s.startsWith('+')) {
    const plan = Object.values(PLANS).find((p) => digits.startsWith(p.dial));
    if (plan) return toE164(plan, digits.slice(plan.dial.length));
    return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
  }

  // A local-format number with no market to infer the country from is
  // ambiguous: reject rather than guess a country code.
  const plan = market ? PLANS[market as MarketCode] : undefined;
  if (!plan) return null;
  // Local first: "55 1234-5678" is a valid number in Brazil's area 55.
  return (
    toE164(plan, digits) ??
    (digits.startsWith(plan.dial)
      ? toE164(plan, digits.slice(plan.dial.length))
      : null)
  );
}

/**
 * Deterministic phone → E.164 normalization for the web-chat contact form.
 *
 * Unlike extractContact (LLM-based, transcript-driven), this handles a value
 * the buyer typed into a dedicated phone field, so a small rule set suffices:
 * strip formatting, resolve the country prefix from the agent's market when
 * the buyer typed a local number, and apply Argentina's WhatsApp quirk (mobile
 * numbers need a `9` between the country and area codes).
 *
 * Returns null when the result is not a plausible E.164 number — the caller
 * should bounce the form with an "invalid phone" error, never guess.
 */

import type { MarketCode } from '@reeltor/listings';

// Keyed off MarketCode so a future market added to MARKET_CODES without a dial
// code here is a COMPILE error (rather than silently normalizing local numbers
// to null and dropping the lead).
const DIAL_CODES: Record<MarketCode, string> = {
  AR: '54',
  BR: '55',
  UAE: '971',
  US: '1',
  MX: '52',
  ES: '34',
  UK: '44',
};

export function normalizePhoneE164(raw: string, market?: string | null): string | null {
  // Keep digits and a possible leading '+'; buyers paste numbers with spaces,
  // dots, dashes and parentheses.
  let s = raw.trim().replace(/[^\d+]/g, '');
  if (s.startsWith('00')) s = `+${s.slice(2)}`;

  let digits: string;
  if (s.startsWith('+')) {
    digits = s.slice(1).replace(/\D/g, '');
  } else {
    const dial = market ? DIAL_CODES[market as MarketCode] : undefined;
    // A local-format number with no market to infer the country from is
    // ambiguous — reject rather than guess a country code.
    if (!dial) return null;
    // Drop trunk zeros ("011 4555-1234" → "1145551234") before prefixing.
    const local = s.replace(/\D/g, '').replace(/^0+/, '');
    digits = dial + local;
  }

  // Argentina: WhatsApp-reachable mobiles are +54 9 <area><number>. A buyer
  // typing the usual local format ("11 5555 4444") or +54 without the 9 ends
  // up at 12 digits; insert the 9 so the agent's tap-to-chat link works.
  if (digits.startsWith('54') && !digits.startsWith('549') && digits.length === 12) {
    digits = `549${digits.slice(2)}`;
  }

  return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
}

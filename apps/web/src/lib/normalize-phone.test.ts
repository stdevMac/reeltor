import { describe, expect, it } from 'vitest';
import { normalizePhoneE164 } from './normalize-phone';

describe('normalizePhoneE164', () => {
  it('passes through a well-formed international number', () => {
    expect(normalizePhoneE164('+1 415 555 2671', null)).toBe('+14155552671');
  });

  it('converts 00-prefix to +', () => {
    expect(normalizePhoneE164('0055 11 91234 5678', null)).toBe('+5511912345678');
  });

  it('prefixes the market dial code for local numbers', () => {
    expect(normalizePhoneE164('11 91234-5678', 'BR')).toBe('+5511912345678');
    expect(normalizePhoneE164('(415) 555-2671', 'US')).toBe('+14155552671');
  });

  it('prefixes the dial code for the newer first-class markets (MX/ES/UK)', () => {
    expect(normalizePhoneE164('55 1234 5678', 'MX')).toBe('+525512345678');
    expect(normalizePhoneE164('612 345 678', 'ES')).toBe('+34612345678');
    expect(normalizePhoneE164('07911 123456', 'UK')).toBe('+447911123456');
  });

  it('inserts the AR WhatsApp 9 for local and +54 numbers missing it', () => {
    expect(normalizePhoneE164('11 5555 4444', 'AR')).toBe('+5491155554444');
    expect(normalizePhoneE164('+54 11 5555 4444', null)).toBe('+5491155554444');
    // Already has the 9 — untouched.
    expect(normalizePhoneE164('+54 9 11 5555 4444', null)).toBe('+5491155554444');
  });

  it('strips trunk zeros before prefixing', () => {
    expect(normalizePhoneE164('011 5555 4444', 'AR')).toBe('+5491155554444');
  });

  it('rejects local numbers with no market to infer the country from', () => {
    expect(normalizePhoneE164('11 5555 4444', null)).toBeNull();
  });

  it('rejects garbage and too-short numbers', () => {
    expect(normalizePhoneE164('not a phone', 'AR')).toBeNull();
    expect(normalizePhoneE164('123', 'US')).toBeNull();
  });
});

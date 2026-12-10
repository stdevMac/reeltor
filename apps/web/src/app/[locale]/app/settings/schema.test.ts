import { describe, it, expect } from 'vitest';
import {
  phonesMatch,
  settingsSchema,
  withPersonalDistinctFromBusiness,
} from './schema';

describe('phonesMatch (H7)', () => {
  it('returns true for equal E.164 numbers', () => {
    expect(phonesMatch('+5491133334444', '+5491133334444')).toBe(true);
  });

  it('ignores spaces, dashes and leading plus', () => {
    expect(phonesMatch('+54 9 11 3333-4444', '5491133334444')).toBe(true);
    expect(phonesMatch('+15551234567', '+1 555 123 4567')).toBe(true);
  });

  it('returns false for distinct numbers', () => {
    expect(phonesMatch('+5491133334444', '+5491100000000')).toBe(false);
  });

  it('returns false when either side is empty/null/undefined', () => {
    expect(phonesMatch(null, '+5491133334444')).toBe(false);
    expect(phonesMatch('+5491133334444', undefined)).toBe(false);
    expect(phonesMatch('', '+5491133334444')).toBe(false);
    expect(phonesMatch('   ', '+5491133334444')).toBe(false);
  });

  it('matches a work JID against an E.164 personal number', () => {
    expect(phonesMatch('+5491133334444', '5491133334444@s.whatsapp.net')).toBe(true);
  });
});

describe('withPersonalDistinctFromBusiness (H7)', () => {
  const base = {
    slug: 'maria-agent',
    displayName: 'Maria',
    languagesCsv: 'es-AR',
  };

  it('rejects personalWhatsappE164 equal to the business number', () => {
    const schema = withPersonalDistinctFromBusiness('+5491133334444');
    const result = schema.safeParse({
      ...base,
      personalWhatsappE164: '+5491133334444',
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe('same_number');
    }
  });

  it('accepts a personal number distinct from the business number', () => {
    const schema = withPersonalDistinctFromBusiness('+5491100000000');
    const result = schema.safeParse({
      ...base,
      personalWhatsappE164: '+5491133334444',
    });
    expect(result.success).toBe(true);
  });

  it('accepts empty personal number even when business is set', () => {
    // Empty stays optional (profile-completeness gate no longer requires it).
    const schema = withPersonalDistinctFromBusiness('+5491133334444');
    const result = schema.safeParse({
      ...base,
      personalWhatsappE164: '',
    });
    expect(result.success).toBe(true);
  });

  it('skips the distinctness refine when business number is unset', () => {
    const schema = withPersonalDistinctFromBusiness(null);
    const result = schema.safeParse({
      ...base,
      personalWhatsappE164: '+5491133334444',
    });
    expect(result.success).toBe(true);
  });

  it('settingsSchema alone still only validates E.164 shape', () => {
    // Pure shape parse stays unchanged for callers that have not wired the
    // business number yet (settings action escalation).
    expect(
      settingsSchema.safeParse({
        ...base,
        personalWhatsappE164: '+5491133334444',
      }).success,
    ).toBe(true);
  });
});

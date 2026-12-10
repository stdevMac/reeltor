import { describe, expect, it } from 'vitest';
import {
  normalizeWhatsappDigits,
  personalNumberDrifted,
} from './whatsapp-number';

describe('normalizeWhatsappDigits', () => {
  it('strips the + from an E.164 number', () => {
    expect(normalizeWhatsappDigits('+5491155555555')).toBe('5491155555555');
  });
  it('strips the JID host', () => {
    expect(normalizeWhatsappDigits('5491155555555@s.whatsapp.net')).toBe(
      '5491155555555',
    );
  });
  it('returns empty for null/undefined', () => {
    expect(normalizeWhatsappDigits(null)).toBe('');
    expect(normalizeWhatsappDigits(undefined)).toBe('');
  });
});

describe('personalNumberDrifted', () => {
  it('is false when the numbers match across formats', () => {
    expect(
      personalNumberDrifted('+5491155555555', '5491155555555@s.whatsapp.net'),
    ).toBe(false);
  });
  it('is true when the numbers differ', () => {
    expect(
      personalNumberDrifted('+5491155555555', '5491166666666@s.whatsapp.net'),
    ).toBe(true);
  });
  it('is false when either side is missing', () => {
    expect(personalNumberDrifted(null, '5491155555555@s.whatsapp.net')).toBe(
      false,
    );
    expect(personalNumberDrifted('+5491155555555', null)).toBe(false);
  });
});

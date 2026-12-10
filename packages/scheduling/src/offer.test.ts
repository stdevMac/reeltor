import { describe, it, expect } from 'vitest';
import { formatSlotOffer, parseSlotChoice } from './offer';

const slots = [
  { startUtc: new Date('2026-06-08T17:00:00Z'), endUtc: new Date('2026-06-08T17:30:00Z') },
  { startUtc: new Date('2026-06-08T17:30:00Z'), endUtc: new Date('2026-06-08T18:00:00Z') },
];

describe('slot offer', () => {
  it('formats up to 3 numbered options in the agent timezone', () => {
    const text = formatSlotOffer(slots, { timezone: 'UTC', locale: 'en' });
    expect(text).toMatch(/1\./);
    expect(text).toMatch(/2\./);
  });
  it('parses a bare number into the slot index', () => {
    expect(parseSlotChoice('2', 2)).toBe(1);
    expect(parseSlotChoice('the first one', 2)).toBe(null);
    expect(parseSlotChoice('5', 2)).toBe(null);
  });

  it('accepts a clean pick with optional punctuation', () => {
    expect(parseSlotChoice('1', 3)).toBe(0);
    expect(parseSlotChoice('2.', 3)).toBe(1);
    expect(parseSlotChoice('3)', 3)).toBe(2);
    expect(parseSlotChoice('  2  ', 3)).toBe(1);
    expect(parseSlotChoice('el 2', 3)).toBe(1);
    expect(parseSlotChoice('opción 2', 3)).toBe(1);
    expect(parseSlotChoice('2 por favor', 3)).toBe(1);
  });

  it('does not book when a digit is followed by listing facts or a time phrase', () => {
    expect(parseSlotChoice('2 ambientes?', 3)).toBe(null);
    expect(parseSlotChoice('1 baño', 3)).toBe(null);
    expect(parseSlotChoice('3pm mejor', 3)).toBe(null);
    expect(parseSlotChoice('2 baths?', 3)).toBe(null);
    expect(parseSlotChoice('1 parking space?', 3)).toBe(null);
  });
});

import { describe, it, expect } from 'vitest';
import { formatSlotOffer } from './offer';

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
});

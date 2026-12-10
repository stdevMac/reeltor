import { describe, expect, it } from 'vitest';
import {
  isWithinBusinessHours,
  nextBusinessHourStart,
} from '../src/business-hours';

const TZ = 'America/Argentina/Buenos_Aires'; // UTC-3, no DST
const HOURS = {
  mon: { start: '09:00', end: '18:00' },
  tue: { start: '09:00', end: '18:00' },
  wed: { start: '09:00', end: '18:00' },
  thu: { start: '09:00', end: '18:00' },
  fri: { start: '09:00', end: '18:00' },
};

// parseBusinessHours is owned + tested by @reeltor/db (Wave 0); these helpers
// operate on an already-parsed BusinessHours object passed in directly.
describe('isWithinBusinessHours', () => {
  it('unconfigured hours/tz → always open (never defer)', () => {
    expect(isWithinBusinessHours(new Date(), null, TZ)).toBe(true);
    expect(isWithinBusinessHours(new Date(), HOURS, null)).toBe(true);
  });
  it('open inside the window, closed outside it', () => {
    // Wed 2026-07-01 14:00 ART = 17:00Z → open
    expect(isWithinBusinessHours(new Date('2026-07-01T17:00:00Z'), HOURS, TZ)).toBe(true);
    // Wed 2026-07-01 22:00 ART = 2026-07-02 01:00Z → closed (after 18:00)
    expect(isWithinBusinessHours(new Date('2026-07-02T01:00:00Z'), HOURS, TZ)).toBe(false);
    // Sun 2026-07-05 12:00 ART → closed (no sun entry)
    expect(isWithinBusinessHours(new Date('2026-07-05T15:00:00Z'), HOURS, TZ)).toBe(false);
  });
});

describe('nextBusinessHourStart', () => {
  it('returns the next open instant on the same day before opening', () => {
    // Wed 07:00 ART = 10:00Z → next open is Wed 09:00 ART = 12:00Z
    const next = nextBusinessHourStart(new Date('2026-07-01T10:00:00Z'), HOURS, TZ);
    expect(isWithinBusinessHours(next, HOURS, TZ)).toBe(true);
    expect(next.getTime()).toBeGreaterThanOrEqual(new Date('2026-07-01T12:00:00Z').getTime());
    expect(next.getTime()).toBeLessThan(new Date('2026-07-01T12:30:00Z').getTime());
  });
  it('rolls Friday-night over the weekend to Monday', () => {
    // Fri 22:00 ART = Sat 01:00Z → next open Monday 09:00 ART
    const next = nextBusinessHourStart(new Date('2026-07-04T01:00:00Z'), HOURS, TZ);
    expect(isWithinBusinessHours(next, HOURS, TZ)).toBe(true);
    // Monday is 2026-07-06
    expect(next.toISOString().slice(0, 10)).toBe('2026-07-06');
  });
});

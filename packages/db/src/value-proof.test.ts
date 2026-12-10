import { describe, expect, it } from 'vitest';
import {
  INDUSTRY_FIRST_RESPONSE_SECONDS,
  countOutsideBusinessHours,
  durationUnit,
  medianSeconds,
  resolvedWithoutYouPct,
  summarizeSpeedToLead,
} from './value-proof';

describe('medianSeconds', () => {
  it('returns null for an empty sample and the middle value otherwise', () => {
    expect(medianSeconds([])).toBeNull();
    expect(medianSeconds([9, 1, 5])).toBe(5);
  });
  it('averages the two middle values on an even sample', () => {
    expect(medianSeconds([2, 4, 6, 8])).toBe(5);
  });
});

describe('summarizeSpeedToLead', () => {
  it('splits AI from human and keeps the sample size', () => {
    expect(
      summarizeSpeedToLead([
        { seconds: 2, by: 'ai' },
        { seconds: 4, by: 'ai' },
        { seconds: 3600, by: 'human' },
      ]),
    ).toEqual({ aiMedianSeconds: 3, humanMedianSeconds: 3600, sampleSize: 3 });
  });
  it('nulls a side with no samples rather than reporting zero', () => {
    expect(summarizeSpeedToLead([{ seconds: 5, by: 'ai' }]).humanMedianSeconds).toBeNull();
  });
  it('pins the published industry benchmark at 917 minutes', () => {
    expect(INDUSTRY_FIRST_RESPONSE_SECONDS).toBe(917 * 60);
  });
});

describe('resolvedWithoutYouPct', () => {
  it('is a whole percentage and 0 when there were no enquiries', () => {
    expect(resolvedWithoutYouPct({ enquiries: 8, resolvedWithoutAgent: 6, answeredOffHours: 0, viewingsBooked: 0 })).toBe(75);
    expect(resolvedWithoutYouPct({ enquiries: 0, resolvedWithoutAgent: 0, answeredOffHours: 0, viewingsBooked: 0 })).toBe(0);
  });
});

describe('countOutsideBusinessHours', () => {
  const BA = 'America/Argentina/Buenos_Aires';
  const hours = { mon: { start: '09:00', end: '18:00' } };
  it('counts only the replies outside the configured window', () => {
    const stamps = [
      new Date('2026-07-27T15:00:00Z'), // Mon 12:00 BA, inside
      new Date('2026-07-27T04:00:00Z'), // Mon 01:00 BA, outside
      new Date('2026-07-26T15:00:00Z'), // Sun, outside
    ];
    expect(countOutsideBusinessHours(stamps, hours, BA)).toBe(2);
  });
  it('counts nothing when the tz is unknown, never guesses a zone', () => {
    expect(countOutsideBusinessHours([new Date()], hours, null)).toBe(0);
  });
});

describe('durationUnit', () => {
  it('picks seconds, minutes or hours and rounds for display', () => {
    expect(durationUnit(3)).toEqual({ unit: 'seconds', value: 3 });
    expect(durationUnit(180)).toEqual({ unit: 'minutes', value: 3 });
    expect(durationUnit(55020)).toEqual({ unit: 'hours', value: 15 });
  });
});

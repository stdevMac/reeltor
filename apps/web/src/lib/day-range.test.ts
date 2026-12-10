import { describe, it, expect } from 'vitest';
import {
  addCalendarDaysYmd,
  formatLocalClock,
  formatLocalDate,
  formatLocalDateTime,
  localDateYmd,
  localDayRange,
  resolvedTimeZone,
  sparklineDateKeys,
} from './day-range';

describe('localDateYmd', () => {
  it('returns the calendar date in the agent zone, not UTC', () => {
    const at = new Date('2026-09-07T02:30:00.000Z');
    expect(localDateYmd('America/Argentina/Buenos_Aires', at)).toBe('2026-09-06');
    expect(localDateYmd('UTC', at)).toBe('2026-09-07');
  });

  it('falls back to UTC for an unknown zone', () => {
    const at = new Date('2026-09-07T02:30:00.000Z');
    expect(localDateYmd('Not/A_Zone', at)).toBe('2026-09-07');
  });
});

describe('formatLocalDate', () => {
  it('formats the calendar date in the agent zone', () => {
    const at = new Date('2026-09-07T02:30:00.000Z');
    expect(formatLocalDate('en-CA', 'America/Argentina/Buenos_Aires', at)).toBe(
      '2026-09-06',
    );
    expect(formatLocalDate('en-CA', 'UTC', at)).toBe('2026-09-07');
  });

  it('falls back to UTC for an unknown zone', () => {
    const at = new Date('2026-09-07T02:30:00.000Z');
    expect(formatLocalDate('en-CA', 'Not/A_Zone', at)).toBe('2026-09-07');
  });

  it('accepts dateStyle without dropping the agent zone', () => {
    const at = new Date('2026-09-07T20:00:00.000Z');
    expect(
      formatLocalDate('en', 'Asia/Tokyo', at, { dateStyle: 'medium' }),
    ).toBe('Sep 8, 2026');
    expect(
      formatLocalDate('en', 'UTC', at, { dateStyle: 'medium' }),
    ).toBe('Sep 7, 2026');
  });
});

describe('formatLocalDateTime', () => {
  it('formats wall-clock time in the agent zone', () => {
    const at = new Date('2026-09-07T20:00:00.000Z');
    expect(formatLocalDateTime('en', 'Asia/Tokyo', at)).toMatch(/Sep 8, 2026/);
    expect(formatLocalDateTime('en', 'UTC', at)).toMatch(/Sep 7, 2026/);
  });

  it('falls back to UTC for an unknown zone', () => {
    const at = new Date('2026-09-07T20:00:00.000Z');
    expect(formatLocalDateTime('en', 'Not/A_Zone', at)).toMatch(/Sep 7, 2026/);
  });
});

describe('formatLocalClock', () => {
  it('formats hour and minute in the agent zone', () => {
    const at = new Date('2026-09-07T20:00:00.000Z');
    const opts = { hour: '2-digit', minute: '2-digit', hour12: false } as const;
    expect(formatLocalClock('en', 'Asia/Tokyo', at, opts)).toMatch(/05:00/);
    expect(formatLocalClock('en', 'UTC', at, opts)).toMatch(/20:00/);
  });

  it('falls back to UTC for an unknown zone', () => {
    const at = new Date('2026-09-07T20:00:00.000Z');
    expect(
      formatLocalClock('en', 'Not/A_Zone', at, {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }),
    ).toMatch(/20:00/);
  });
});

describe('addCalendarDaysYmd', () => {
  it('shifts YYYY-MM-DD by whole days', () => {
    expect(addCalendarDaysYmd('2026-09-06', 365)).toBe('2027-09-06');
    expect(addCalendarDaysYmd('2026-09-06', -1)).toBe('2026-09-05');
  });
});

describe('resolvedTimeZone', () => {
  it('keeps a valid IANA zone and falls back to UTC', () => {
    expect(resolvedTimeZone('Asia/Tokyo')).toBe('Asia/Tokyo');
    expect(resolvedTimeZone(null)).toBe('UTC');
    expect(resolvedTimeZone('Not/A_Zone')).toBe('UTC');
  });
});

describe('sparklineDateKeys', () => {
  it('ends on the local calendar date, not UTC', () => {
    const at = new Date('2026-09-07T20:00:00.000Z');
    const tokyo = sparklineDateKeys('Asia/Tokyo', at, 3);
    const utc = sparklineDateKeys('UTC', at, 3);
    expect(tokyo[tokyo.length - 1]).toBe('2026-09-08');
    expect(utc[utc.length - 1]).toBe('2026-09-07');
    expect(tokyo).toEqual(['2026-09-06', '2026-09-07', '2026-09-08']);
    expect(utc).toEqual(['2026-09-05', '2026-09-06', '2026-09-07']);
  });
});

describe('localDayRange', () => {
  it('UTC: start is local midnight, end is next midnight', () => {
    const now = new Date('2026-06-29T15:30:00Z');
    const { start, end } = localDayRange('UTC', now);
    expect(start.toISOString()).toBe('2026-06-29T00:00:00.000Z');
    expect(end.toISOString()).toBe('2026-06-30T00:00:00.000Z');
  });

  it('Buenos Aires (UTC-3): local midnight is 03:00Z of the same local day', () => {
    // 00:30Z on the 29th is still the 28th, 21:30, in Buenos Aires.
    const now = new Date('2026-06-29T00:30:00Z');
    const { start, end } = localDayRange('America/Argentina/Buenos_Aires', now);
    expect(start.toISOString()).toBe('2026-06-28T03:00:00.000Z');
    expect(end.toISOString()).toBe('2026-06-29T03:00:00.000Z');
  });

  it('range is exactly 24h on a non-DST day and contains now', () => {
    const now = new Date('2026-06-29T15:30:00Z');
    const { start, end } = localDayRange('America/Argentina/Buenos_Aires', now);
    expect(end.getTime() - start.getTime()).toBe(24 * 60 * 60 * 1000);
    expect(now.getTime()).toBeGreaterThanOrEqual(start.getTime());
    expect(now.getTime()).toBeLessThan(end.getTime());
  });
});

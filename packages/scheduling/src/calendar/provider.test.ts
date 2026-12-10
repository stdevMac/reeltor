import { describe, expect, it } from 'vitest';
import {
  CALENDAR_PROVIDERS,
  getCalendarProvider,
  isCalendarProviderId,
  mergeBusyIntervals,
} from './provider';
// Side-effect: registers google.
import './index';

describe('calendar provider registry', () => {
  it('lists google as the only implemented provider today', () => {
    expect(CALENDAR_PROVIDERS.map((p) => p.id)).toEqual(['google']);
  });

  it('resolves a registered provider by id', () => {
    expect(getCalendarProvider('google')?.id).toBe('google');
  });

  it('returns undefined for an unregistered provider rather than throwing', () => {
    expect(getCalendarProvider('outlook')).toBeUndefined();
  });

  it('type-guards provider ids', () => {
    expect(isCalendarProviderId('google')).toBe(true);
    expect(isCalendarProviderId('caldav')).toBe(false);
  });
});

describe('mergeBusyIntervals', () => {
  it('merges overlapping and touching intervals', () => {
    const merged = mergeBusyIntervals([
      {
        startUtc: new Date('2026-07-30T10:00:00Z'),
        endUtc: new Date('2026-07-30T11:00:00Z'),
      },
      {
        startUtc: new Date('2026-07-30T10:30:00Z'),
        endUtc: new Date('2026-07-30T12:00:00Z'),
      },
      {
        startUtc: new Date('2026-07-30T12:00:00Z'),
        endUtc: new Date('2026-07-30T13:00:00Z'),
      },
      {
        startUtc: new Date('2026-07-30T15:00:00Z'),
        endUtc: new Date('2026-07-30T16:00:00Z'),
      },
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[0]!.endUtc.toISOString()).toBe('2026-07-30T13:00:00.000Z');
  });

  it('drops zero and negative length intervals', () => {
    expect(
      mergeBusyIntervals([
        {
          startUtc: new Date('2026-07-30T10:00:00Z'),
          endUtc: new Date('2026-07-30T10:00:00Z'),
        },
        {
          startUtc: new Date('2026-07-30T12:00:00Z'),
          endUtc: new Date('2026-07-30T11:00:00Z'),
        },
      ]),
    ).toEqual([]);
  });

  it('is a no-op on an empty list', () => {
    expect(mergeBusyIntervals([])).toEqual([]);
  });
});

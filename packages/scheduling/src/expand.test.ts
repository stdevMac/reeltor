import { describe, it, expect } from 'vitest';
import { expandWeeklyWindows, type Window, type SlotSettings } from './expand';

const settings: SlotSettings = {
  slotLengthMin: 30, bufferMin: 0, minNoticeHours: 0, horizonDays: 7,
  holdExpiryHours: 24, reminderLeadMin: 120, bookingsEnabledDefault: true,
};

describe('expandWeeklyWindows', () => {
  it('produces 30-min slots inside a single weekday window', () => {
    const windows: Window[] = [{ weekday: 1, startMinute: 17 * 60, endMinute: 18 * 60 }];
    const from = new Date('2026-06-08T00:00:00Z');
    const slots = expandWeeklyWindows({ windows, settings: { ...settings, horizonDays: 1 }, tz: 'UTC', fromUtc: from });
    expect(slots).toHaveLength(2);
    expect(slots[0]!.startUtc.toISOString()).toBe('2026-06-08T17:00:00.000Z');
    expect(slots[1]!.startUtc.toISOString()).toBe('2026-06-08T17:30:00.000Z');
  });
  it('honors buffer between slots', () => {
    const windows: Window[] = [{ weekday: 1, startMinute: 17 * 60, endMinute: 18 * 60 }];
    const slots = expandWeeklyWindows({ windows, settings: { ...settings, bufferMin: 30, horizonDays: 1 }, tz: 'UTC', fromUtc: new Date('2026-06-08T00:00:00Z') });
    expect(slots).toHaveLength(1);
    expect(slots[0]!.startUtc.toISOString()).toBe('2026-06-08T17:00:00.000Z');
  });
  it('computes local wall-clock time in a DST zone (America/New_York)', () => {
    const windows: Window[] = [{ weekday: 1, startMinute: 9 * 60, endMinute: 9 * 60 + 30 }];
    const slots = expandWeeklyWindows({ windows, settings: { ...settings, horizonDays: 1 }, tz: 'America/New_York', fromUtc: new Date('2026-06-08T00:00:00Z') });
    expect(slots).toHaveLength(1);
    expect(slots[0]!.startUtc.toISOString()).toBe('2026-06-08T13:00:00.000Z');
  });
});

describe('DST correctness', () => {
  // 2026-03-08 is the US spring-forward Sunday (02:00 local jumps to 03:00).
  it('keeps a 09:00 window at 09:00 local on a spring-forward day', () => {
    const windows: Window[] = [{ weekday: 0, startMinute: 9 * 60, endMinute: 9 * 60 + 30 }];
    const slots = expandWeeklyWindows({
      windows,
      settings: { ...settings, horizonDays: 1 },
      tz: 'America/New_York',
      fromUtc: new Date('2026-03-08T00:00:00Z'),
    });
    expect(slots).toHaveLength(1);
    // 09:00 EDT === 13:00Z. The exact-duration bug produced 14:00Z (10:00 local).
    expect(slots[0]!.startUtc.toISOString()).toBe('2026-03-08T13:00:00.000Z');
  });

  it('skips window minutes that do not exist on the spring-forward day', () => {
    const windows: Window[] = [{ weekday: 0, startMinute: 2 * 60, endMinute: 3 * 60 }];
    const slots = expandWeeklyWindows({
      windows,
      settings: { ...settings, horizonDays: 1 },
      tz: 'America/New_York',
      fromUtc: new Date('2026-03-08T00:00:00Z'),
    });
    expect(slots).toHaveLength(0);
  });

  // 2026-11-01 is the US fall-back Sunday (01:00 local happens twice).
  it('keeps a 09:00 window at 09:00 local on a fall-back day', () => {
    const windows: Window[] = [{ weekday: 0, startMinute: 9 * 60, endMinute: 9 * 60 + 30 }];
    const slots = expandWeeklyWindows({
      windows,
      settings: { ...settings, horizonDays: 1 },
      tz: 'America/New_York',
      fromUtc: new Date('2026-11-01T00:00:00Z'),
    });
    expect(slots).toHaveLength(1);
    // 09:00 EST === 14:00Z. The exact-duration bug produced 13:00Z (08:00 local).
    expect(slots[0]!.startUtc.toISOString()).toBe('2026-11-01T14:00:00.000Z');
  });

  it('is unaffected in a no-DST market (America/Argentina/Buenos_Aires)', () => {
    const windows: Window[] = [{ weekday: 0, startMinute: 15 * 60, endMinute: 15 * 60 + 30 }];
    const slots = expandWeeklyWindows({
      windows,
      settings: { ...settings, horizonDays: 1 },
      tz: 'America/Argentina/Buenos_Aires',
      fromUtc: new Date('2026-03-08T00:00:00Z'),
    });
    expect(slots).toHaveLength(1);
    expect(slots[0]!.startUtc.toISOString()).toBe('2026-03-08T18:00:00.000Z');
  });
});

describe('overlapping windows', () => {
  it('never offers the same or a colliding slot twice', () => {
    const windows: Window[] = [
      { weekday: 1, startMinute: 12 * 60 + 15, endMinute: 14 * 60 },
      { weekday: 1, startMinute: 11 * 60, endMinute: 13 * 60 },
    ];
    const slots = expandWeeklyWindows({
      windows,
      settings: { ...settings, horizonDays: 1 },
      tz: 'UTC',
      fromUtc: new Date('2026-06-08T00:00:00Z'),
    });
    expect(slots.map((s) => s.startUtc.toISOString().slice(11, 16))).toEqual([
      '11:00', '11:30', '12:00', '12:30', '13:00', '13:30',
    ]);
  });
});

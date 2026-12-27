import { DateTime } from 'luxon';

export interface Window {
  weekday: number; // 0=Sun … 6=Sat
  startMinute: number; // minutes from local midnight
  endMinute: number;
}

export interface SlotSettings {
  slotLengthMin: number;
  bufferMin: number;
  minNoticeHours: number;
  horizonDays: number;
  holdExpiryHours: number;
  reminderLeadMin: number;
  bookingsEnabledDefault: boolean;
}

export interface Slot {
  startUtc: Date;
  endUtc: Date;
}

export interface ExpandInput {
  windows: Window[];
  settings: SlotSettings;
  tz: string; // IANA zone
  fromUtc: Date;
}

// luxon weekday: 1=Mon … 7=Sun. Our weekday: 0=Sun … 6=Sat.
function luxonWeekday(jsWeekday: number): number {
  return jsWeekday === 0 ? 7 : jsWeekday;
}

/**
 * Join windows that overlap on the same weekday. The editor accepts 09:00-13:00
 * plus 12:00-17:00, and expanding each on its own would offer 12:00 twice (or
 * two colliding slot grids). Windows that only touch keep their own grid.
 */
function mergeOverlappingWindows(windows: Window[]): Window[] {
  const sorted = [...windows].sort(
    (a, b) => a.weekday - b.weekday || a.startMinute - b.startMinute,
  );
  const merged: Window[] = [];
  for (const w of sorted) {
    const last = merged[merged.length - 1];
    if (last && last.weekday === w.weekday && w.startMinute < last.endMinute) {
      last.endMinute = Math.max(last.endMinute, w.endMinute);
    } else {
      merged.push({ ...w });
    }
  }
  return merged;
}

/**
 * Expand recurring weekly windows into concrete UTC slots over the horizon.
 * Pure: no DB, no clock beyond the passed `fromUtc`.
 *
 * DST: `day.plus({ days })` is CALENDAR arithmetic in luxon, so day iteration
 * is safe. Minute arithmetic is not: `plus({ minutes })` adds an EXACT
 * duration, so on a spring-forward day a 09:00 window materialized as
 * midnight + 540 minutes lands at 10:00 local (and at 08:00 local on a
 * fall-back day). We set the wall-clock fields instead, which luxon resolves
 * against that day's real offset.
 *
 * Nonexistent local times (the spring-forward gap) are DROPPED: luxon shifts
 * them forward, so we compare the resolved hour/minute against what we asked
 * for and skip on mismatch. A 02:30 window is genuinely unbookable that day.
 * Ambiguous local times (the fall-back hour, which happens twice) resolve to
 * luxon's first (pre-transition) instant, which is deterministic and matches
 * what a buyer reading "01:30" expects.
 */
export function expandWeeklyWindows(input: ExpandInput): Slot[] {
  const { settings, tz, fromUtc } = input;
  const windows = mergeOverlappingWindows(input.windows);
  const step = settings.slotLengthMin + settings.bufferMin;
  if (step <= 0) return [];
  const startDay = DateTime.fromJSDate(fromUtc, { zone: tz }).startOf('day');
  const horizonEnd = new Date(fromUtc.getTime() + settings.horizonDays * 24 * 60 * 60 * 1000);
  // Iterate one extra local-calendar day to handle timezone offsets where
  // startOf('day') is earlier than fromUtc (e.g. UTC-4 can start the local
  // day up to 12h before fromUtc, meaning the nth local day spans beyond the
  // nominal horizon).
  const slots: Slot[] = [];

  for (let d = 0; d <= settings.horizonDays; d++) {
    const day = startDay.plus({ days: d });
    for (const w of windows) {
      if (day.weekday !== luxonWeekday(w.weekday)) continue;
      for (let m = w.startMinute; m + settings.slotLengthMin <= w.endMinute; m += step) {
        const hour = Math.floor(m / 60);
        const minute = m % 60;
        const start = day.set({ hour, minute, second: 0, millisecond: 0 });
        if (!start.isValid) continue;
        // Spring-forward gap: luxon pushed the requested wall clock forward, so
        // this local time does not exist on this calendar day.
        if (start.hour !== hour || start.minute !== minute) continue;
        const end = start.plus({ minutes: settings.slotLengthMin });
        const startUtc = start.toUTC().toJSDate();
        if (startUtc.getTime() < fromUtc.getTime()) continue;
        if (startUtc.getTime() >= horizonEnd.getTime()) continue;
        slots.push({ startUtc, endUtc: end.toUTC().toJSDate() });
      }
    }
  }
  slots.sort((a, b) => a.startUtc.getTime() - b.startUtc.getTime());
  return slots;
}

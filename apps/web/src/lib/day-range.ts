// Timezone-aware "today" boundaries. Given an IANA tz and an instant, return
// the UTC Dates for local-midnight today and local-midnight tomorrow. Used by
// the dashboard "Hoy" card so "today" follows the agent's clock, not UTC.

/** `YYYY-MM-DD` for the given instant in `timeZone` (not UTC). */
export function localDateYmd(timeZone: string, at: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(at);
  } catch {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(at);
  }
}

/** Shift a calendar `YYYY-MM-DD` by whole days without UTC-midnight surprises. */
export function addCalendarDaysYmd(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** IANA zone if valid, otherwise UTC. Used before interpolating into SQL. */
export function resolvedTimeZone(timeZone: string | null | undefined): string {
  const zone = timeZone || 'UTC';
  try {
    Intl.DateTimeFormat(undefined, { timeZone: zone });
    return zone;
  } catch {
    return 'UTC';
  }
}

/**
 * Inclusive calendar dates for a sparkline: `sinceDays` local days ending
 * on the local date of `now`. Does not walk 24h UTC steps (DST would skip
 * or duplicate a day).
 */
export function sparklineDateKeys(
  timeZone: string,
  now: Date,
  sinceDays: number,
): string[] {
  const zone = resolvedTimeZone(timeZone);
  const today = localDateYmd(zone, now);
  const keys: string[] = [];
  for (let i = sinceDays - 1; i >= 0; i--) {
    keys.push(addCalendarDaysYmd(today, -i));
  }
  return keys;
}

/** Locale date in `timeZone` (falls back to UTC if the zone is invalid). */
export function formatLocalDate(
  locale: string,
  timeZone: string,
  at: Date,
  options?: Intl.DateTimeFormatOptions,
): string {
  try {
    return at.toLocaleDateString(locale, {
      timeZone: timeZone || 'UTC',
      ...options,
    });
  } catch {
    return at.toLocaleDateString(locale, { timeZone: 'UTC', ...options });
  }
}

/** Locale date+time in `timeZone` (falls back to UTC if the zone is invalid). */
export function formatLocalDateTime(
  locale: string,
  timeZone: string,
  at: Date,
): string {
  try {
    return at.toLocaleString(locale, {
      timeZone: timeZone || 'UTC',
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  } catch {
    return at.toLocaleString(locale, {
      timeZone: 'UTC',
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  }
}

/** Locale clock (or custom parts) in `timeZone` (falls back to UTC). */
export function formatLocalClock(
  locale: string,
  timeZone: string,
  at: Date,
  options: Intl.DateTimeFormatOptions = {
    hour: '2-digit',
    minute: '2-digit',
  },
): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      timeZone: timeZone || 'UTC',
      ...options,
    }).format(at);
  } catch {
    return new Intl.DateTimeFormat(locale, {
      timeZone: 'UTC',
      ...options,
    }).format(at);
  }
}

function tzOffsetMs(timeZone: string, date: Date): number {
  // offset = (wall-clock reading in tz) − (the underlying UTC instant).
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const p = Object.fromEntries(
    dtf.formatToParts(date).map((x) => [x.type, x.value]),
  ) as Record<string, string>;
  // '24' can appear at midnight in some engines; normalize to 0.
  const hour = p.hour === '24' ? 0 : Number(p.hour);
  const asUTC = Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    hour,
    Number(p.minute),
    Number(p.second),
  );
  return asUTC - date.getTime();
}

function zonedMidnightUtc(
  y: number,
  m: number,
  d: number,
  timeZone: string,
): Date {
  // Guess the UTC instant of local midnight, correct by the tz offset at that
  // instant, then once more: on DST days the offset differs at the first guess.
  const guess = Date.UTC(y, m - 1, d, 0, 0, 0);
  const offset = tzOffsetMs(timeZone, new Date(guess));
  const offset2 = tzOffsetMs(timeZone, new Date(guess - offset));
  return new Date(guess - offset2);
}

export function localDayRange(
  timeZone: string,
  now: Date = new Date(),
): { start: Date; end: Date } {
  // en-CA renders YYYY-MM-DD, which we split for the local calendar date.
  const ymd = localDateYmd(timeZone, now);
  const [y, m, d] = ymd.split('-').map(Number);
  const start = zonedMidnightUtc(y!, m!, d!, timeZone);
  // +1 day handled by Date arithmetic in zonedMidnightUtc's Date.UTC.
  const end = zonedMidnightUtc(y!, m!, d! + 1, timeZone);
  return { start, end };
}

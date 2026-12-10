/**
 * FROZEN Wave-0 contract for the agent's working hours. Stored as JSON in the
 * EXISTING `agent_profile.business_hours` TEXT column (not a new column), paired
 * with `agent_profile.timezone` (IANA string, e.g. 'America/Argentina/Buenos_Aires').
 *
 * Shape: { [weekday]: { start: 'HH:MM', end: 'HH:MM' } } where weekday is one of
 * BUSINESS_HOURS_DAY_KEYS (lowercase mon..sun) and times are 24-hour 'HH:MM'.
 * A missing weekday means "closed that day". Lane A (off-hours escalation) and
 * Lane C (daily briefing) MUST read it through parseBusinessHours so they share
 * one validation — never hand-roll JSON.parse on the column.
 */
export type BusinessHours = Record<string, { start: string; end: string }>;

/** Canonical weekday keys, Monday-first. Callers map a tz-aware date to one of these. */
export const BUSINESS_HOURS_DAY_KEYS = [
  'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun',
] as const;

const DAY_SET = new Set<string>(BUSINESS_HOURS_DAY_KEYS);
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Parse + validate the raw `business_hours` text column into BusinessHours.
 * Returns null for null/blank/non-JSON/non-object input or when no valid day
 * survives. Unknown weekday keys are silently dropped. A malformed window on a
 * KNOWN weekday key (non-object window, non-string start/end, or a value that
 * fails the HH:MM regex) rejects the ENTIRE value — the call returns null, never
 * a partial map. Surviving entries are guaranteed to have HH:MM start/end.
 *
 * Note: chronological order is NOT enforced (start may be >= end). Callers that
 * care about overnight/zero-length windows must handle that themselves or
 * disallow it at write time.
 */
/**
 * Normalize "9", "9:00", "09:00", "9.30", "18h" → "HH:MM".
 * Returns null when the value is not a plausible clock time.
 */
function normalizeClock(raw: string): string | null {
  const s = raw.trim().toLowerCase().replace(/h$/, '').replace('.', ':');
  const m = s.match(/^(\d{1,2})(?::(\d{2}))?$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = m[2] !== undefined ? Number(m[2]) : 0;
  if (!Number.isFinite(h) || !Number.isFinite(min)) return null;
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

const WEEKDAY_RANGE: Record<string, readonly string[]> = {
  // Spanish / Portuguese common abbreviations in LatAm agent copy.
  lun: ['mon'],
  mar: ['tue'],
  mie: ['wed'],
  mié: ['wed'],
  jue: ['thu'],
  vie: ['fri'],
  sab: ['sat'],
  sáb: ['sat'],
  dom: ['sun'],
  mon: ['mon'],
  tue: ['tue'],
  wed: ['wed'],
  thu: ['thu'],
  fri: ['fri'],
  sat: ['sat'],
  sun: ['sun'],
  // Ranges the settings placeholder encourages: "Lun-Vie 9-18"
  'lun-vie': ['mon', 'tue', 'wed', 'thu', 'fri'],
  'lun a vie': ['mon', 'tue', 'wed', 'thu', 'fri'],
  'lun-sáb': ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
  'lun-sab': ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
  'mon-fri': ['mon', 'tue', 'wed', 'thu', 'fri'],
  'mon-sat': ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
  'seg-sex': ['mon', 'tue', 'wed', 'thu', 'fri'], // pt-BR segunda–sexta
  'seg a sex': ['mon', 'tue', 'wed', 'thu', 'fri'],
};

/**
 * Best-effort parse of free-text hours agents type into the settings field
 * (e.g. "Lun-Vie 9-18", "Mon-Fri 09:00-18:00", "Lun a Vie, 10:00–18:00").
 * Returns null when no day range + time window can be extracted.
 */
export function parseFreeTextBusinessHours(
  raw: string | null | undefined,
): BusinessHours | null {
  if (!raw || !raw.trim()) return null;
  const text = raw
    .normalize('NFD')
    .replace(/\p{M}/gu, '') // strip accents for matching
    .toLowerCase()
    .replace(/[–—]/g, '-')
    .replace(/,/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Time window: first "H:MM-H:MM" or "H-H" pair in the string.
  const timeMatch = text.match(
    /(\d{1,2}(?::\d{2})?)\s*(?:h)?\s*-\s*(\d{1,2}(?::\d{2})?)\s*(?:h)?/,
  );
  if (!timeMatch) return null;
  const start = normalizeClock(timeMatch[1]!);
  const end = normalizeClock(timeMatch[2]!);
  if (!start || !end) return null;

  // Day range: try multi-token keys first (longest match wins).
  let days: readonly string[] | null = null;
  const keys = Object.keys(WEEKDAY_RANGE).sort((a, b) => b.length - a.length);
  for (const key of keys) {
    // "lun a vie" is stored without accents after normalize.
    const needle = key.normalize('NFD').replace(/\p{M}/gu, '');
    if (text.includes(needle)) {
      days = WEEKDAY_RANGE[key]!;
      break;
    }
  }
  if (!days) {
    // Bare "lun vie" without a dash still counts as Mon–Fri range if both present.
    if (/\blun\b/.test(text) && /\bvie\b/.test(text)) {
      days = WEEKDAY_RANGE['lun-vie']!;
    } else if (/\bmon\b/.test(text) && /\bfri\b/.test(text)) {
      days = WEEKDAY_RANGE['mon-fri']!;
    } else if (/\bseg\b/.test(text) && /\bsex\b/.test(text)) {
      days = WEEKDAY_RANGE['seg-sex']!;
    }
  }
  if (!days || days.length === 0) return null;

  const out: BusinessHours = {};
  for (const d of days) out[d] = { start, end };
  return out;
}

export function parseBusinessHours(raw: string | null | undefined): BusinessHours | null {
  if (!raw || !raw.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Settings UI historically stores free text ("Lun-Vie 9-18"). Accept it so
    // off-hours escalation deferral actually works for real agents.
    return parseFreeTextBusinessHours(raw);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return parseFreeTextBusinessHours(raw);
  }
  const out: BusinessHours = {};
  for (const [day, win] of Object.entries(parsed as Record<string, unknown>)) {
    if (!DAY_SET.has(day)) continue;
    if (typeof win !== 'object' || win === null) return null;
    const { start, end } = win as { start?: unknown; end?: unknown };
    if (typeof start !== 'string' || typeof end !== 'string') return null;
    if (!HHMM.test(start) || !HHMM.test(end)) return null;
    out[day] = { start, end };
  }
  if (Object.keys(out).length > 0) return out;
  // JSON object with no valid days (e.g. `{}`) — try free-text fallback only if
  // the original string wasn't pure JSON-looking empty object... actually `{}`
  // should stay null. Free-text fallback only on non-object parse failures.
  return null;
}

/**
 * Generic fallback window for agents who never configured business hours.
 * Deliberately market-agnostic: Mon..Fri 09:00-18:00 in the agent's OWN tz.
 * Callers that need "was this off-hours" (weekly digest, dashboard) pass this
 * when `parseBusinessHours` returns null; callers that must not assume hours
 * (off-hours escalation deferral) keep passing null.
 */
export const DEFAULT_BUSINESS_HOURS: BusinessHours = {
  mon: { start: '09:00', end: '18:00' },
  tue: { start: '09:00', end: '18:00' },
  wed: { start: '09:00', end: '18:00' },
  thu: { start: '09:00', end: '18:00' },
  fri: { start: '09:00', end: '18:00' },
};

const SHORT_TO_DAY: Record<string, string> = {
  sun: 'sun', mon: 'mon', tue: 'tue', wed: 'wed', thu: 'thu', fri: 'fri', sat: 'sat',
};

/** The agent's local weekday key + minutes-since-midnight at `at`, in `tz`. */
export function zonedWeekdayMinutes(
  at: Date,
  tz: string,
): { weekday: string; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const hour = Number(get('hour')) % 24;
  const minute = Number(get('minute'));
  return {
    weekday: SHORT_TO_DAY[get('weekday').toLowerCase()] ?? 'mon',
    minutes: hour * 60 + minute,
  };
}

/**
 * True when `at` falls inside the configured hours. Unconfigured hours OR tz
 * => true (we never treat an unconfigured agent as closed). Canonical home:
 * `@reeltor/conversation` re-exports this so there is exactly ONE window rule.
 */
export function isWithinBusinessHours(
  at: Date,
  hours: BusinessHours | null,
  tz: string | null,
): boolean {
  if (!hours || !tz) return true;
  const { weekday, minutes } = zonedWeekdayMinutes(at, tz);
  const day = hours[weekday];
  if (!day) return false;
  const [sH = 0, sM = 0] = day.start.split(':').map(Number);
  const [eH = 0, eM = 0] = day.end.split(':').map(Number);
  return minutes >= sH * 60 + sM && minutes < eH * 60 + eM;
}

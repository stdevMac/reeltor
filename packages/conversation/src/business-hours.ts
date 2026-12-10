import type { BusinessHours } from '@reeltor/db';
// The window rule now lives in @reeltor/db (which already owns BusinessHours +
// parseBusinessHours) so the worker and the web app can classify an off-hours
// message without importing this LLM-coupled package. Re-exported here so every
// existing conversation-side import keeps working unchanged.
import { isWithinBusinessHours } from '@reeltor/db';
export { isWithinBusinessHours } from '@reeltor/db';

// BusinessHours + parseBusinessHours are owned by @reeltor/db (Wave 0). This
// module only operates on an ALREADY-PARSED BusinessHours object; the raw
// business_hours TEXT column is converted once at the consumption site
// (conversation-policy / handler) via @reeltor/db's parseBusinessHours.
export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

/** The next instant at/after `now` when the agent is open. Scans forward in
 *  15-minute steps (≤ 8 days) — sufficient granularity for a morning
 *  escalation summary, and DST-safe because each candidate is re-checked in tz.
 *  Unconfigured hours/tz → `now`. Fallback (no open window found) → now + 12h. */
export function nextBusinessHourStart(now: Date, hours: BusinessHours | null, tz: string | null): Date {
  if (!hours || !tz) return now;
  const STEP = 15 * 60 * 1000;
  const limit = now.getTime() + 8 * 24 * 60 * 60 * 1000;
  for (let t = Math.ceil(now.getTime() / STEP) * STEP; t <= limit; t += STEP) {
    const cand = new Date(t);
    if (isWithinBusinessHours(cand, hours, tz)) return cand;
  }
  return new Date(now.getTime() + 12 * 60 * 60 * 1000);
}

import type { Slot } from './expand';

export interface BusyInterval { startUtc: Date; endUtc: Date; }
export interface FilterInput {
  slots: Slot[];
  busy: BusyInterval[];
  now: Date;
  minNoticeHours: number;
  /**
   * M13: travel buffer (minutes) the agent needs between viewings. A busy
   * interval is widened by bufferMin on each side before the overlap check, so
   * a slot landing within bufferMin of a booked viewing is also removed (not
   * just raw overlaps). OPTIONAL — defaults to 0 (no buffer) so `expand` and
   * other callers stay back-compat.
   */
  bufferMin?: number;
}

function overlaps(a: Slot, b: BusyInterval): boolean {
  return a.startUtc < b.endUtc && b.startUtc < a.endUtc;
}

/** Remove slots that overlap any busy interval (±bufferMin) or fall within min-notice. */
export function filterOpenSlots(input: FilterInput): Slot[] {
  const cutoff = new Date(input.now.getTime() + input.minNoticeHours * 60 * 60 * 1000);
  const bufferMs = Math.max(0, input.bufferMin ?? 0) * 60_000;
  const buffered: BusyInterval[] = input.busy.map((b) => ({
    startUtc: new Date(b.startUtc.getTime() - bufferMs),
    endUtc: new Date(b.endUtc.getTime() + bufferMs),
  }));
  return input.slots.filter((s) => s.startUtc >= cutoff && !buffered.some((b) => overlaps(s, b)));
}

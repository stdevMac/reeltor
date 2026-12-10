import { describe, it, expect } from 'vitest';
import { filterOpenSlots } from './availability';
import type { Slot } from './expand';

const slot = (iso: string, min = 30): Slot => ({
  startUtc: new Date(iso),
  endUtc: new Date(new Date(iso).getTime() + min * 60_000),
});

describe('filterOpenSlots', () => {
  const slots: Slot[] = [slot('2026-06-08T17:00:00Z'), slot('2026-06-08T17:30:00Z'), slot('2026-06-08T18:00:00Z')];
  it('removes slots overlapping a busy interval', () => {
    const busy = [{ startUtc: new Date('2026-06-08T17:15:00Z'), endUtc: new Date('2026-06-08T17:45:00Z') }];
    const open = filterOpenSlots({ slots, busy, now: new Date('2026-06-08T00:00:00Z'), minNoticeHours: 0 });
    expect(open.map((s) => s.startUtc.toISOString())).toEqual(['2026-06-08T18:00:00.000Z']);
  });
  it('removes slots inside the min-notice window', () => {
    const open = filterOpenSlots({ slots, busy: [], now: new Date('2026-06-08T16:50:00Z'), minNoticeHours: 1 });
    expect(open.map((s) => s.startUtc.toISOString())).toEqual(['2026-06-08T18:00:00.000Z']);
  });
  it('removes slots that land within bufferMin of a busy interval', () => {
    // A busy 16:30-17:00 viewing leaves the 17:00 slot back-to-back. With
    // bufferMin=15 the agent needs travel buffer, so the 17:00 slot must drop.
    const busy = [{ startUtc: new Date('2026-06-08T16:30:00Z'), endUtc: new Date('2026-06-08T17:00:00Z') }];
    const open = filterOpenSlots({ slots, busy, now: new Date('2026-06-08T00:00:00Z'), minNoticeHours: 0, bufferMin: 15 });
    expect(open.map((s) => s.startUtc.toISOString())).toEqual([
      '2026-06-08T17:30:00.000Z',
      '2026-06-08T18:00:00.000Z',
    ]);
  });
  it('defaults bufferMin to 0 (back-to-back slots stay open) for back-compat', () => {
    const busy = [{ startUtc: new Date('2026-06-08T16:30:00Z'), endUtc: new Date('2026-06-08T17:00:00Z') }];
    const open = filterOpenSlots({ slots, busy, now: new Date('2026-06-08T00:00:00Z'), minNoticeHours: 0 });
    expect(open.map((s) => s.startUtc.toISOString())).toEqual([
      '2026-06-08T17:00:00.000Z',
      '2026-06-08T17:30:00.000Z',
      '2026-06-08T18:00:00.000Z',
    ]);
  });
});

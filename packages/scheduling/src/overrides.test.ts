import { describe, expect, it } from 'vitest';
import { applyOverrides, type AvailabilityOverride } from './overrides';

const slot = (iso: string, mins = 30) => ({
  startUtc: new Date(iso),
  endUtc: new Date(new Date(iso).getTime() + mins * 60_000),
});

describe('applyOverrides', () => {
  const slots = [
    slot('2026-07-30T12:00:00Z'),
    slot('2026-07-30T15:00:00Z'),
    slot('2026-07-31T12:00:00Z'),
  ];

  it('returns the slots untouched when there are no overrides', () => {
    expect(applyOverrides(slots, [], 'UTC')).toHaveLength(3);
  });

  it('blocks a whole day', () => {
    const o: AvailabilityOverride[] = [
      {
        localDate: '2026-07-30',
        kind: 'block',
        startMinute: null,
        endMinute: null,
        label: 'Feriado',
      },
    ];
    expect(
      applyOverrides(slots, o, 'UTC').map((s) => s.startUtc.toISOString()),
    ).toEqual(['2026-07-31T12:00:00.000Z']);
  });

  it('blocks only the given minute range on that day', () => {
    const o: AvailabilityOverride[] = [
      {
        localDate: '2026-07-30',
        kind: 'block',
        startMinute: 11 * 60,
        endMinute: 13 * 60,
        label: null,
      },
    ];
    expect(
      applyOverrides(slots, o, 'UTC').map((s) => s.startUtc.toISOString()),
    ).toEqual(['2026-07-30T15:00:00.000Z', '2026-07-31T12:00:00.000Z']);
  });

  it('resolves the local date in the agent timezone, not UTC', () => {
    // 2026-07-31T02:00Z is 30 July 23:00 in Buenos Aires.
    const s = [slot('2026-07-31T02:00:00Z')];
    const o: AvailabilityOverride[] = [
      {
        localDate: '2026-07-30',
        kind: 'block',
        startMinute: null,
        endMinute: null,
        label: null,
      },
    ];
    expect(applyOverrides(s, o, 'America/Argentina/Buenos_Aires')).toHaveLength(
      0,
    );
    expect(applyOverrides(s, o, 'UTC')).toHaveLength(1);
  });

  it('an open override adds a slot-free day back only where windows already ran', () => {
    // 'open' never invents slots; it cancels a block on the same day, which is
    // how a holiday preset gets individually overridden by the agent.
    const o: AvailabilityOverride[] = [
      {
        localDate: '2026-07-30',
        kind: 'block',
        startMinute: null,
        endMinute: null,
        label: 'Feriado',
      },
      {
        localDate: '2026-07-30',
        kind: 'open',
        startMinute: null,
        endMinute: null,
        label: null,
      },
    ];
    expect(applyOverrides(slots, o, 'UTC')).toHaveLength(3);
  });
});

describe('blocks at the end of the day', () => {
  it('removes a slot that ends exactly at local midnight', () => {
    const late = [slot('2026-07-30T21:00:00Z'), slot('2026-07-30T23:30:00Z')];
    const o: AvailabilityOverride[] = [
      {
        localDate: '2026-07-30',
        kind: 'block',
        startMinute: 22 * 60,
        endMinute: 24 * 60,
        label: null,
      },
    ];
    expect(applyOverrides(late, o, 'UTC').map((s) => s.startUtc.toISOString())).toEqual([
      '2026-07-30T21:00:00.000Z',
    ]);
  });
});

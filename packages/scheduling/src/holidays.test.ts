import { describe, expect, it } from 'vitest';
import { holidayOverridesFor, resolveHolidayMarket } from './holidays';

const presets = [
  { marketCode: 'AR', localDate: '2026-12-25', name: 'Navidad' },
  { marketCode: 'AR', localDate: '2026-05-25', name: 'Revolución de Mayo' },
  { marketCode: 'BR', localDate: '2026-09-07', name: 'Independência' },
];

describe('resolveHolidayMarket', () => {
  it('prefers the agent workspace market', () => {
    expect(resolveHolidayMarket({ agentMarket: 'BR', listingMarket: 'AR' })).toBe(
      'BR',
    );
  });
  it('falls back to a listing market when the workspace has none', () => {
    expect(
      resolveHolidayMarket({ agentMarket: null, listingMarket: 'AR' }),
    ).toBe('AR');
  });
  it('returns null when no market is known, so nothing is assumed', () => {
    expect(
      resolveHolidayMarket({ agentMarket: null, listingMarket: null }),
    ).toBeNull();
  });
});

describe('holidayOverridesFor', () => {
  it("maps a market's presets to whole-day block overrides", () => {
    expect(holidayOverridesFor(presets, 'AR', '2026-01-01', '2026-12-31')).toEqual([
      {
        localDate: '2026-05-25',
        kind: 'block',
        startMinute: null,
        endMinute: null,
        label: 'Revolución de Mayo',
      },
      {
        localDate: '2026-12-25',
        kind: 'block',
        startMinute: null,
        endMinute: null,
        label: 'Navidad',
      },
    ]);
  });

  it('returns nothing for a market with no seeded holidays yet, instead of guessing', () => {
    expect(
      holidayOverridesFor(presets, 'UAE', '2026-01-01', '2026-12-31'),
    ).toEqual([]);
  });

  it('respects the requested date range', () => {
    expect(
      holidayOverridesFor(presets, 'AR', '2026-06-01', '2026-12-31'),
    ).toHaveLength(1);
  });
});

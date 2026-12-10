import { and, eq, gte, lte } from 'drizzle-orm';
import { db, marketHolidayPresets } from '@reeltor/db';
import type { AvailabilityOverride } from './overrides';

export interface HolidayPreset {
  marketCode: string;
  localDate: string;
  name: string;
}

/**
 * Which market's holiday list to offer.
 *
 * The workspace market wins; a listing market is the fallback for agents who
 * never set one. When nothing is known we return null and the UI simply offers
 * no presets: guessing a country from a locale would be wrong (es-AR is the
 * default Spanish catalog, not a statement about where the agent works).
 */
export function resolveHolidayMarket(args: {
  agentMarket: string | null;
  listingMarket: string | null;
}): string | null {
  return args.agentMarket ?? args.listingMarket ?? null;
}

/** Turn a market's presets into whole-day block overrides, date-ascending. */
export function holidayOverridesFor(
  presets: HolidayPreset[],
  marketCode: string | null,
  fromLocalDate: string,
  toLocalDate: string,
): AvailabilityOverride[] {
  if (!marketCode) return [];
  return presets
    .filter(
      (p) =>
        p.marketCode === marketCode &&
        p.localDate >= fromLocalDate &&
        p.localDate <= toLocalDate,
    )
    .sort((a, b) => a.localDate.localeCompare(b.localDate))
    .map((p) => ({
      localDate: p.localDate,
      kind: 'block' as const,
      startMinute: null,
      endMinute: null,
      label: p.name,
    }));
}

/** Load presets for one market from the data table. */
export async function loadHolidayPresets(
  marketCode: string,
  fromLocalDate: string,
  toLocalDate: string,
): Promise<HolidayPreset[]> {
  return db
    .select({
      marketCode: marketHolidayPresets.marketCode,
      localDate: marketHolidayPresets.localDate,
      name: marketHolidayPresets.name,
    })
    .from(marketHolidayPresets)
    .where(
      and(
        eq(marketHolidayPresets.marketCode, marketCode),
        gte(marketHolidayPresets.localDate, fromLocalDate),
        lte(marketHolidayPresets.localDate, toLocalDate),
      ),
    );
}

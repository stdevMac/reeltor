import { and, eq, gte, lte } from 'drizzle-orm';
import { DateTime } from 'luxon';
import { availabilityOverrides, db } from '@reeltor/db';
import type { Slot } from './expand';

export interface AvailabilityOverride {
  /** 'YYYY-MM-DD' in the agent timezone. */
  localDate: string;
  kind: 'block' | 'open';
  /** Minutes from local midnight; null/null means the whole day. */
  startMinute: number | null;
  endMinute: number | null;
  label: string | null;
}

/**
 * Subtract date-specific blocks from expanded slots.
 *
 * Precedence: an 'open' row on a date cancels every 'block' on that same date.
 * That is what makes holiday PRESETS safe to apply wholesale: the agent adds one
 * 'open' row for the holiday they actually work, instead of hunting down the
 * preset. 'open' never invents availability, because slots only ever come from
 * the agent's weekly windows.
 */
export function applyOverrides(
  slots: Slot[],
  overrides: AvailabilityOverride[],
  timezone: string,
): Slot[] {
  if (overrides.length === 0) return slots;
  const openDates = new Set(
    overrides.filter((o) => o.kind === 'open').map((o) => o.localDate),
  );
  const blocks = overrides.filter(
    (o) => o.kind === 'block' && !openDates.has(o.localDate),
  );
  if (blocks.length === 0) return slots;
  const byDate = new Map<string, AvailabilityOverride[]>();
  for (const b of blocks) {
    const list = byDate.get(b.localDate) ?? [];
    list.push(b);
    byDate.set(b.localDate, list);
  }
  return slots.filter((s) => {
    const local = DateTime.fromJSDate(s.startUtc, { zone: timezone });
    const dayBlocks = byDate.get(local.toFormat('yyyy-MM-dd'));
    if (!dayBlocks) return true;
    const minute = local.hour * 60 + local.minute;
    // Start plus duration, not the end's wall clock: a slot ending at midnight
    // reads 00:00 there and would slip past a block on its own evening.
    const endMinute =
      minute + (s.endUtc.getTime() - s.startUtc.getTime()) / 60_000;
    for (const b of dayBlocks) {
      if (b.startMinute === null || b.endMinute === null) return false; // whole day
      // Half-open overlap: the slot is removed if any part of it is blocked.
      if (minute < b.endMinute && b.startMinute < endMinute) return false;
    }
    return true;
  });
}

/** Load an agent's overrides intersecting a local-date range (inclusive). */
export async function listOverrides(
  userId: string,
  fromLocalDate: string,
  toLocalDate: string,
): Promise<AvailabilityOverride[]> {
  const rows = await db
    .select({
      localDate: availabilityOverrides.localDate,
      kind: availabilityOverrides.kind,
      startMinute: availabilityOverrides.startMinute,
      endMinute: availabilityOverrides.endMinute,
      label: availabilityOverrides.label,
    })
    .from(availabilityOverrides)
    .where(
      and(
        eq(availabilityOverrides.userId, userId),
        gte(availabilityOverrides.localDate, fromLocalDate),
        lte(availabilityOverrides.localDate, toLocalDate),
      ),
    );
  return rows.map((r) => ({
    localDate: r.localDate,
    kind: r.kind === 'open' ? 'open' : 'block',
    startMinute: r.startMinute,
    endMinute: r.endMinute,
    label: r.label,
  }));
}

/** Replace ALL of an agent's overrides (the editor saves whole, like windows). */
export async function setOverrides(
  userId: string,
  overrides: AvailabilityOverride[],
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .delete(availabilityOverrides)
      .where(eq(availabilityOverrides.userId, userId));
    if (overrides.length > 0) {
      await tx.insert(availabilityOverrides).values(
        overrides.map((o) => ({
          userId,
          localDate: o.localDate,
          kind: o.kind,
          startMinute: o.startMinute,
          endMinute: o.endMinute,
          label: o.label,
        })),
      );
    }
  });
}

import { and, eq, gte, inArray } from 'drizzle-orm';
import { DateTime } from 'luxon';
import {
  db,
  agentProfile,
  schedulingSettings,
  availabilityWindows,
  viewings,
  calendarBusyBlocks,
  agentCalendarConnections,
} from '@reeltor/db';
import { expandWeeklyWindows, type SlotSettings, type Slot } from './expand';
import { filterOpenSlots } from './availability';
import { applyOverrides, listOverrides } from './overrides';

const DEFAULT_SETTINGS: SlotSettings = {
  slotLengthMin: 30,
  bufferMin: 15,
  minNoticeHours: 12,
  horizonDays: 21,
  holdExpiryHours: 24,
  reminderLeadMin: 120,
  bookingsEnabledDefault: true,
};

export interface ComputeOpts {
  days?: number;
  now?: Date;
  /** Immutable workspace of the public listing/conversation being scheduled. */
  workspaceOrgId?: string | null;
}

/** Compute the agent's open viewing slots over `days` (defaults to horizon). */
export async function computeOpenSlots(
  userId: string,
  opts: ComputeOpts = {},
): Promise<Slot[]> {
  const now = opts.now ?? new Date();
  const [[profile], [settingsRow]] = await Promise.all([
    db
      .select({ tz: agentProfile.timezone })
      .from(agentProfile)
      .where(eq(agentProfile.userId, userId))
      .limit(1),
    db
      .select()
      .from(schedulingSettings)
      .where(eq(schedulingSettings.userId, userId))
      .limit(1),
  ]);
  const tz = profile?.tz ?? 'UTC';
  const settings: SlotSettings = settingsRow
    ? {
        slotLengthMin: settingsRow.slotLengthMin,
        bufferMin: settingsRow.bufferMin,
        minNoticeHours: settingsRow.minNoticeHours,
        horizonDays: settingsRow.horizonDays,
        holdExpiryHours: settingsRow.holdExpiryHours,
        reminderLeadMin: settingsRow.reminderLeadMin,
        bookingsEnabledDefault: settingsRow.bookingsEnabledDefault,
      }
    : DEFAULT_SETTINGS;

  // L32: bookingsEnabledDefault is the agent's master switch for public
  // self-serve booking. When it's off, offer NOTHING — every consumer
  // (the /slots GET and the public viewings POST validation) reads its open
  // slots from here, so gating once here disables booking everywhere without
  // each call-site re-checking. Settings absent → DEFAULT_SETTINGS (enabled).
  if (!settings.bookingsEnabledDefault) return [];

  const horizonDays = Math.min(
    opts.days ?? settings.horizonDays,
    settings.horizonDays,
  );
  // A viewing that just ended still blocks its travel buffer, and requestViewing
  // enforces that, so keep it in the busy set until the buffer has passed.
  const busySince = new Date(now.getTime() - settings.bufferMin * 60_000);
  const zoneNow = DateTime.fromJSDate(now, { zone: tz });

  const [windows, busyRows, externalBusy, overrides] = await Promise.all([
    db
    .select({
      weekday: availabilityWindows.weekday,
      startMinute: availabilityWindows.startMinute,
      endMinute: availabilityWindows.endMinute,
    })
    .from(availabilityWindows)
    .where(eq(availabilityWindows.userId, userId)),
    db
      .select({ startUtc: viewings.startAt, endUtc: viewings.endAt })
      .from(viewings)
      .where(
        and(
          // Calendar conflicts are global per human agent, matching the
          // database exclusion constraint. A Personal dashboard switch must not
          // make Team bookings disappear (or allow the same human to overlap).
          eq(viewings.userId, userId),
          inArray(viewings.status, ['pending', 'confirmed']),
          gte(viewings.endAt, busySince),
        ),
      ),
    // External busy time. Read from the CACHE table only: computeOpenSlots is
    // on the public /slots path and the in-chat AI path, so it must never make
    // a network call to Google. The worker refreshes the cache; a stale or
    // empty cache degrades to today's behaviour (viewings-only conflicts)
    // instead of failing the booking flow.
    db
    .select({
      startUtc: calendarBusyBlocks.startAt,
      endUtc: calendarBusyBlocks.endAt,
    })
    .from(calendarBusyBlocks)
    .innerJoin(
      agentCalendarConnections,
      eq(agentCalendarConnections.id, calendarBusyBlocks.connectionId),
    )
    .where(
      and(
        eq(calendarBusyBlocks.userId, userId),
        eq(agentCalendarConnections.readBusyEnabled, true),
        gte(calendarBusyBlocks.endAt, busySince),
      ),
    ),
    listOverrides(
      userId,
      zoneNow.toFormat('yyyy-MM-dd'),
      zoneNow.plus({ days: horizonDays + 1 }).toFormat('yyyy-MM-dd'),
    ),
  ]);
  if (windows.length === 0) return [];

  const candidates = expandWeeklyWindows({
    windows,
    settings: { ...settings, horizonDays },
    tz,
    fromUtc: now,
  });

  // Date-specific overrides (vacation, holidays, one-off blocks) are applied
  // AFTER the weekly expansion and BEFORE the busy filter: they subtract from
  // what the recurring rules produced.
  const afterOverrides = applyOverrides(candidates, overrides, tz);

  return filterOpenSlots({
    slots: afterOverrides,
    busy: [...busyRows, ...externalBusy],
    now,
    minNoticeHours: settings.minNoticeHours,
    // M13: honor the agent's travel buffer against already-booked viewings.
    bufferMin: settings.bufferMin,
  });
}

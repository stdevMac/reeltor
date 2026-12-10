import { ensureUserCached as ensureUser } from '@/lib/ensure-user';
import {
  getOrCreateSchedulingSettings,
  getAvailabilityWindows,
  listOverrides,
  loadHolidayPresets,
  holidayOverridesFor,
  resolveHolidayMarket,
} from '@reeltor/scheduling';
import { db, agentProfile } from '@reeltor/db';
import { eq } from 'drizzle-orm';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { AvailabilityEditor } from './AvailabilityEditor';
import { ALLOWED_TIMEZONES } from '@reeltor/listings';
import { env } from '@/env';
import { addCalendarDaysYmd, localDateYmd } from '@/lib/day-range';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'nav' });
  return { title: t('availability') };
}


export default async function AvailabilityPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const [user, t, tCommon] = await Promise.all([
    ensureUser(),
    getTranslations({ locale, namespace: 'availability' }),
    getTranslations({ locale, namespace: 'common' }),
  ]);
  const [settings, windows, profileRows] = await Promise.all([
    getOrCreateSchedulingSettings(user.id),
    getAvailabilityWindows(user.id),
    db
      .select({
        tz: agentProfile.timezone,
        market: agentProfile.market,
        calendarFeedToken: agentProfile.calendarFeedToken,
      })
      .from(agentProfile)
      .where(eq(agentProfile.userId, user.id))
      .limit(1),
  ]);
  const tz = profileRows[0]?.tz ?? 'UTC';
  // Holiday + override windows follow the agent's calendar date. UTC
  // `toISOString().slice(0, 10)` jumps a day after 21:00 ART.
  const today = localDateYmd(tz);
  const yearOut = addCalendarDaysYmd(today, 365);
  const overrides = await listOverrides(user.id, today, yearOut);
  // Holidays are market-keyed DATA. We do not guess from locale; without a
  // market we simply offer no presets. city is not market - keep null for now
  // unless agent_profile gains a market field later.
  const market = resolveHolidayMarket({
    agentMarket: profileRows[0]?.market ?? null,
    listingMarket: null,
  });
  const holidayPresets = market
    ? holidayOverridesFor(
        await loadHolidayPresets(market, today, yearOut),
        market,
        today,
        yearOut,
      )
    : [];
  const feedToken = profileRows[0]?.calendarFeedToken ?? null;
  const calendarFeedUrl = feedToken
    ? `${env.APP_URL}/api/public/calendar/${feedToken}`
    : null;
  const timezoneLabelTimestamp = Date.now();
  return (
    <AvailabilityEditor
      timezone={tz}
      locale={locale}
      timezones={ALLOWED_TIMEZONES}
      timezoneLabelTimestamp={timezoneLabelTimestamp}
      initialSettings={{
        slotLengthMin: settings.slotLengthMin,
        bufferMin: settings.bufferMin,
        minNoticeHours: settings.minNoticeHours,
        horizonDays: settings.horizonDays,
        holdExpiryHours: settings.holdExpiryHours,
        reminderLeadMin: settings.reminderLeadMin,
        bookingsEnabledDefault: settings.bookingsEnabledDefault,
      }}
      initialWindows={windows.map((w) => ({
        weekday: w.weekday,
        startMinute: w.startMinute,
        endMinute: w.endMinute,
      }))}
      initialOverrides={overrides}
      holidayPresets={holidayPresets}
      calendarFeedUrl={calendarFeedUrl}
      labels={{
        title: t('title'),
        description: t('description'),
        timezoneNote: t('timezoneNote'),
        timezoneHint: t('timezoneHint'),
        timezoneSave: t('timezoneSave'),
        timezoneSaving: t('timezoneSaving'),
        timezoneSaved: t('timezoneSaved'),
        timezoneInvalid: t('timezoneInvalid'),
        timezoneUnauthorized: t('timezoneUnauthorized'),
        timezoneError: t('timezoneError'),
        timezoneUnsetWarning: t('timezoneUnsetWarning'),
        timezoneUseDetected: t.raw('timezoneUseDetected'),
        weeklyWindows: t('weeklyWindows'),
        bookingsEnabled: t('bookingsEnabled'),
        bookingsEnabledHint: t('bookingsEnabledHint'),
        bookingsDisabledWarning: t('bookingsDisabledWarning'),
        emptyWindows: t('emptyWindows'),
        addWindow: t('addWindow'),
        day: t('day'),
        from: t('from'),
        to: t('to'),
        remove: t('remove'),
        bookingRules: t('bookingRules'),
        bookingRulesHint: t('bookingRulesHint'),
        slotLength: t('slotLength'),
        slotLengthHint: t('slotLengthHint'),
        buffer: t('buffer'),
        bufferHint: t('bufferHint'),
        minNotice: t('minNotice'),
        minNoticeHint: t('minNoticeHint'),
        horizon: t('horizon'),
        horizonHint: t('horizonHint'),
        holdExpiry: t('holdExpiry'),
        holdExpiryHint: t('holdExpiryHint'),
        reminderLead: t('reminderLead'),
        reminderLeadHint: t('reminderLeadHint'),
        saveButton: t('saveButton'),
        saving: tCommon('saving'),
        saved: t('saved'),
        saveError: t('saveError'),
        saveErrorUnauthorized: t('saveErrorUnauthorized'),
        saveErrorInvalidWindows: t('saveErrorInvalidWindows'),
        saveErrorInvalidSettings: t('saveErrorInvalidSettings'),
        windowEndBeforeStart: t('windowEndBeforeStart'),
        dateOverrides: t('dateOverrides'),
        dateOverridesHint: t('dateOverridesHint'),
        addOverride: t('addOverride'),
        overrideWholeDay: t('overrideWholeDay'),
        overrideLabel: t('overrideLabel'),
        addHolidays: t('addHolidays'),
        holidaysUnavailable: t('holidaysUnavailable'),
        overrideRemove: t('overrideRemove'),
        overridesSaved: t('overridesSaved'),
        overrideDate: t('overrideDate'),
        overridesSaveError: t('overridesSaveError'),
        calendarFeed: t('calendarFeed'),
        calendarFeedHint: t('calendarFeedHint'),
        calendarFeedGenerate: t('calendarFeedGenerate'),
        calendarFeedRegenerate: t('calendarFeedRegenerate'),
        calendarFeedCopied: t('calendarFeedCopied'),
        calendarFeedCopy: t('calendarFeedCopy'),
        days: [
          t('days.0'),
          t('days.1'),
          t('days.2'),
          t('days.3'),
          t('days.4'),
          t('days.5'),
          t('days.6'),
        ],
      }}
    />
  );
}

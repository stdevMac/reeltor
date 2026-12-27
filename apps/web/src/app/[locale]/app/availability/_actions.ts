'use server';

import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { ensureUser, UnauthenticatedError } from '@/lib/ensure-user';
import { resolveActorOrFail } from '@/lib/action-auth';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { setAvailabilityWindows, updateSchedulingSettings, setOverrides } from '@reeltor/scheduling';
import { agentProfile, db } from '@reeltor/db';
import { and, eq, isNull } from 'drizzle-orm';
import { timezoneSchema } from '../settings/schema';
import { ALLOWED_TIMEZONES } from '@reeltor/listings';
import { closestTimezone } from '@/lib/closest-timezone';
import { isLocale } from '@reeltor/i18n';
import { env } from '@/env';

export type SaveTimezoneResult =
  | { ok: true }
  | {
      ok: false;
      error:
        | 'invalid_timezone'
        | 'unauthorized'
        | 'viewer_read_only'
        | 'save_failed';
    };

export async function saveTimezoneAction(
  locale: string,
  timezone: string,
): Promise<SaveTimezoneResult> {
  if (!isLocale(locale)) return { ok: false, error: 'save_failed' };
  let user: Awaited<ReturnType<typeof ensureUser>>;
  try {
    user = await ensureUser();
  } catch (err) {
    if (err instanceof UnauthenticatedError) {
      return { ok: false, error: 'unauthorized' };
    }
    console.error('[availability] timezone authentication failed', { err });
    return { ok: false, error: 'save_failed' };
  }
  // Read-only (role 'viewer') team members cannot change org scheduling. No-op
  // for solo users and manager/agent members.
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return { ok: false, error: 'viewer_read_only' };
    }
    throw err;
  }
  const parsed = timezoneSchema.safeParse(timezone);
  if (!parsed.success) return { ok: false, error: 'invalid_timezone' };
  try {
    const updated = await db
      .update(agentProfile)
      .set({ timezone: parsed.data })
      .where(eq(agentProfile.userId, user.id))
      .returning({ userId: agentProfile.userId });
    if (updated.length !== 1) {
      console.error('[availability] anomalous timezone update result', {
        userId: user.id,
        rowCount: updated.length,
      });
      return { ok: false, error: 'save_failed' };
    }
  } catch (err) {
    console.error('[availability] timezone save failed', { userId: user.id, err });
    return { ok: false, error: 'save_failed' };
  }
  revalidatePath(`/${locale}/app/availability`);
  revalidatePath(`/${locale}/app/settings`);
  return { ok: true };
}

/** Saves the browser's zone for an agent who has none. Never replaces a choice. */
export async function adoptBrowserTimezoneAction(timezone: string): Promise<boolean> {
  const user = await ensureUser();
  const zone = closestTimezone(timezone, ALLOWED_TIMEZONES);
  if (!zone) return false;
  const updated = await db
    .update(agentProfile)
    .set({ timezone: zone })
    .where(and(eq(agentProfile.userId, user.id), isNull(agentProfile.timezone)))
    .returning({ userId: agentProfile.userId });
  return updated.length === 1;
}

const WindowSchema = z
  .object({
    weekday: z.number().int().min(0).max(6),
    startMinute: z.number().int().min(0).max(1440),
    endMinute: z.number().int().min(0).max(1440),
  })
  .refine((w) => w.startMinute < w.endMinute, { message: 'start_after_end' });

const SettingsSchema = z.object({
  slotLengthMin: z.number().int().min(5).max(240),
  bufferMin: z.number().int().min(0).max(240),
  minNoticeHours: z.number().int().min(0).max(168),
  horizonDays: z.number().int().min(1).max(90),
  holdExpiryHours: z.number().int().min(1).max(168),
  reminderLeadMin: z.number().int().min(0).max(1440),
  // Master switch for self-serve booking. computeOpenSlots returns [] when this
  // is false, which disables the public /slots feed, the public booking POST and
  // the in-chat AI offer in one place. Optional so an older client payload keeps
  // the stored value instead of silently flipping it on.
  bookingsEnabledDefault: z.boolean().optional(),
});

export async function saveAvailabilityAction(input: {
  /**
   * Active UI locale. REQUIRED: the real route is `/[locale]/app/availability`,
   * so a bare `revalidatePath('/app/availability')` invalidates a path that does
   * not exist and the agent's next load serves the stale cached page. Mirrors
   * saveTimezoneAction above, which already prefixes correctly.
   */
  locale: string;
  windows: unknown;
  settings: unknown;
}): Promise<{ ok: boolean; error?: string }> {
  if (!isLocale(input.locale)) return { ok: false, error: 'save_failed' };
  // ensureUser() THROWS for a stale session (deleted/purged user row); the old
  // `if (!user)` branch was dead code that could never run. Mirrors
  // saveTimezoneAction above.
  const actor = await resolveActorOrFail();
  if (!actor.ok) return { ok: false, error: 'unauthorized' };
  const user = actor.user;
  // Read-only (role 'viewer') team members cannot change org scheduling.
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return { ok: false, error: 'viewer_read_only' };
    }
    throw err;
  }
  const windows = z.array(WindowSchema).safeParse(input.windows);
  const settings = SettingsSchema.safeParse(input.settings);
  if (!windows.success) return { ok: false, error: 'invalid_windows' };
  if (!settings.success) return { ok: false, error: 'invalid_settings' };
  try {
    await updateSchedulingSettings(user.id, settings.data);
    await setAvailabilityWindows(user.id, windows.data);
  } catch (err) {
    // A DB/persistence failure must surface as a typed result the editor can
    // localize — never an unhandled throw that leaves the Save button stuck on
    // "Saving…" with no feedback. Maps to the generic saveError label.
    console.error('[availability] save failed', { userId: user.id, err });
    return { ok: false, error: 'save_failed' };
  }
  revalidatePath(`/${input.locale}/app/availability`);
  return { ok: true };
}


/**
 * Mint (or rotate) the .ics subscription token. Rotating is the revoke path:
 * calendar clients hold the URL forever, so the only way to cut one off is to
 * change the token. Returns the full URL for the agent to copy.
 */
export async function generateCalendarFeedTokenAction(
  locale: string,
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  if (!isLocale(locale)) return { ok: false, error: 'save_failed' };
  let user: Awaited<ReturnType<typeof ensureUser>>;
  try {
    user = await ensureUser();
  } catch (err) {
    if (err instanceof UnauthenticatedError) {
      return { ok: false, error: 'unauthorized' };
    }
    return { ok: false, error: 'save_failed' };
  }
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) return { ok: false, error: 'viewer_read_only' };
    throw err;
  }
  const token = randomBytes(16).toString('hex');
  const updated = await db
    .update(agentProfile)
    .set({ calendarFeedToken: token })
    .where(eq(agentProfile.userId, user.id))
    .returning({ userId: agentProfile.userId });
  if (updated.length !== 1) return { ok: false, error: 'save_failed' };
  revalidatePath(`/${locale}/app/availability`);
  return { ok: true, url: `${env.APP_URL}/api/public/calendar/${token}` };
}

const OverrideSchema = z
  .object({
    localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    kind: z.enum(['block', 'open']),
    startMinute: z.number().int().min(0).max(1440).nullable(),
    endMinute: z.number().int().min(0).max(1440).nullable(),
    label: z.string().max(120).nullable(),
  })
  .refine(
    (o) =>
      (o.startMinute === null && o.endMinute === null) ||
      (o.startMinute !== null &&
        o.endMinute !== null &&
        o.startMinute < o.endMinute),
    { message: 'invalid_range' },
  );

export async function saveOverridesAction(input: {
  locale: string;
  overrides: unknown;
}): Promise<{ ok: boolean; error?: string }> {
  if (!isLocale(input.locale)) return { ok: false, error: 'save_failed' };
  const actor = await resolveActorOrFail();
  if (!actor.ok) return { ok: false, error: 'unauthorized' };
  const user = actor.user;
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) return { ok: false, error: 'viewer_read_only' };
    throw err;
  }
  // 366 is one full year of whole-day blocks, which is far more than any real
  // agent needs and cheap to store; beyond that is abuse, not usage.
  const parsed = z.array(OverrideSchema).max(366).safeParse(input.overrides);
  if (!parsed.success) return { ok: false, error: 'invalid_overrides' };
  try {
    await setOverrides(user.id, parsed.data);
  } catch (err) {
    console.error('[availability] overrides save failed', { userId: user.id, err });
    return { ok: false, error: 'save_failed' };
  }
  revalidatePath(`/${input.locale}/app/availability`);
  return { ok: true };
}

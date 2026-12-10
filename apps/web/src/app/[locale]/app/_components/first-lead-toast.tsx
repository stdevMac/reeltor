import type { ReactElement } from 'react';
import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import type { Locale } from '@reeltor/i18n';
import { ensureUser } from '@/lib/ensure-user';
import { getInstanceConfig } from '@/lib/instance-config';

/**
 * First-lead celebration toast.
 *
 * Server component — decides whether to render the toast based on:
 *   1. user.first_lead_celebrated_at is set AND within the last 7 days
 *   2. the dismissal cookie (`flt_seen`) is NOT present
 *
 * Both conditions must hold. The simpler design (one column, one cookie)
 * sidesteps a second `first_lead_toast_dismissed_at` column — once the
 * cookie is set, this component renders nothing for the rest of the
 * 7-day window. After 7 days the column-age check drops the toast on its
 * own, so a missing cookie (new device, cleared storage) still won't
 * resurrect a stale celebration.
 *
 * The dismiss button is a tiny inline server action that sets the cookie
 * and revalidates the current path — no client bundle, no JS required.
 *
 * Bails silently on any failure: a missing column (pre-migration), a
 * thrown ensureUser (rare), or a DB blip should never break the layout.
 */
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
export const DISMISS_COOKIE = 'flt_seen';
const COOKIE_MAX_AGE_S = 14 * 24 * 60 * 60; // 14d — comfortably longer than the 7d server window

async function dismissFirstLeadToast(): Promise<void> {
  'use server';
  const jar = await cookies();
  jar.set(DISMISS_COOKIE, '1', {
    maxAge: COOKIE_MAX_AGE_S,
    path: '/',
    sameSite: 'lax',
  });
  revalidatePath('/');
}

export async function FirstLeadToast({
  locale,
}: {
  locale: Locale;
}): Promise<ReactElement | null> {
  let celebratedAt: Date | null = null;
  try {
    const user = await ensureUser();
    celebratedAt = user.firstLeadCelebratedAt ?? null;
  } catch {
    return null;
  }
  if (!celebratedAt) return null;

  const ageMs = Date.now() - celebratedAt.getTime();
  if (ageMs < 0 || ageMs > SEVEN_DAYS_MS) return null;

  const jar = await cookies();
  if (jar.get(DISMISS_COOKIE)?.value === '1') return null;

  const [t, instance] = await Promise.all([
    getTranslations({ locale }),
    getInstanceConfig().catch(() => null),
  ]);
  const brand = instance?.productName || 'Realtor';
  const ctaHref = `/${locale}/app/inbox`;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="first-lead-toast"
      className="fixed right-4 top-4 z-50 w-80 rounded-2xl border border-sand-300/30 bg-surface p-4 shadow-xl shadow-black/40"
    >
      <p className="text-xs font-semibold text-sand-200">
        {t('celebrations.firstLead.title')}
      </p>
      <p className="mt-2 text-sm leading-snug text-neutral-100">
        {t('celebrations.firstLead.body', { brand })}
      </p>
      <div className="mt-3 flex items-center justify-between gap-3">
        <a
          href={ctaHref}
          className="inline-flex min-h-9 items-center justify-center rounded-lg bg-sand-200 px-3.5 py-1.5 text-xs font-medium text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
        >
          {t('celebrations.firstLead.cta')}
        </a>
        <form action={dismissFirstLeadToast}>
          <button
            type="submit"
            className="inline-flex min-h-9 items-center rounded-lg px-2.5 text-xs font-medium text-neutral-400 transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-neutral-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
          >
            {t('celebrations.firstLead.dismiss')}
          </button>
        </form>
      </div>
    </div>
  );
}

import Link from 'next/link';
import { getLocale, getTranslations, setRequestLocale } from 'next-intl/server';
import { APP_BTN_PRIMARY, APP_EYEBROW } from '@/components/app-chrome';

/**
 * In-shell 404 for every authed route that calls `notFound()` (inbox threads,
 * videos, leads, unknown paths). Keeps the sidebar so the agent is never
 * dropped onto the marketing 404 mid-session. Listings has its own, more
 * specific boundary one level down.
 */
export default async function AppNotFound() {
  const locale = await getLocale();
  setRequestLocale(locale);
  const t = await getTranslations({ locale, namespace: 'notFound' });

  return (
    <section className="flex flex-col items-center justify-center py-24 text-center">
      <div className={`${APP_EYEBROW} text-neutral-400`}>
        {t('label')}
      </div>
      <h1 className="mt-4 font-display text-2xl font-semibold leading-[1.08] tracking-tighter text-neutral-50 md:text-3xl">
        {t('inAppTitle')}
      </h1>
      <p className="mt-3 max-w-[44ch] text-sm leading-relaxed text-neutral-400">
        {t('inAppBody')}
      </p>
      <Link
        href={`/${locale}/app`}
        className={`mt-8 ${APP_BTN_PRIMARY}`}
      >
        {t('inAppCta')}
      </Link>
    </section>
  );
}

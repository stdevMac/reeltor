import Link from 'next/link';
import { getLocale, getTranslations, setRequestLocale } from 'next-intl/server';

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
      <div className="text-[11.5px] font-medium uppercase tracking-[0.1em] text-neutral-400">
        {t('label')}
      </div>
      <h1 className="mt-4 font-display text-[28px] font-semibold leading-[1.08] tracking-tighter text-neutral-50">
        {t('inAppTitle')}
      </h1>
      <p className="mt-3 max-w-[44ch] text-[14px] leading-relaxed text-neutral-400">
        {t('inAppBody')}
      </p>
      <Link
        href={`/${locale}/app`}
        className="mt-8 inline-flex min-h-11 items-center gap-2 rounded-full bg-sand-200 px-5 text-[14px] font-medium text-neutral-950 transition hover:bg-sand-100 active:scale-[0.98]"
      >
        {t('inAppCta')}
      </Link>
    </section>
  );
}

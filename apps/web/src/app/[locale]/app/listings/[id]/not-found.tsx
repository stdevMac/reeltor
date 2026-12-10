import Link from 'next/link';
import { getTranslations, getLocale, setRequestLocale } from 'next-intl/server';
import { APP_BTN_PRIMARY } from '@/components/app-chrome';

/**
 * Friendly 404 inside the authed app shell for unknown listing IDs.
 * Rendered by Next.js when page.tsx calls `notFound()`.
 */
export default async function ListingNotFound() {
  const locale = await getLocale();
  setRequestLocale(locale);
  const t = await getTranslations({ locale, namespace: 'listings' });

  return (
    <section className="flex flex-col items-center justify-center py-24 text-center">
      <div className="font-mono text-xs tabular-nums text-neutral-400">
        404
      </div>
      <h1 className="mt-4 font-display text-3xl font-semibold leading-tight tracking-tight text-neutral-50">
        {t('notFound.title')}
      </h1>
      <p className="mt-3 max-w-[44ch] text-sm leading-relaxed text-neutral-400">
        {t('notFound.body')}
      </p>
      <Link
        href={`/${locale}/app/listings`}
        className={`mt-8 ${APP_BTN_PRIMARY}`}
      >
        {t('notFound.cta')}
      </Link>
    </section>
  );
}

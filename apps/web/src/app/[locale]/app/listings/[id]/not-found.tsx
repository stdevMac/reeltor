import Link from 'next/link';
import { getTranslations, getLocale, setRequestLocale } from 'next-intl/server';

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
      <div className="font-mono text-[11px] uppercase tracking-[0.2em] text-neutral-500">
        404
      </div>
      <h1 className="mt-4 font-display text-[28px] font-semibold leading-[1.08] tracking-tighter text-neutral-50">
        {t('notFound.title')}
      </h1>
      <p className="mt-3 max-w-[44ch] text-[14px] leading-relaxed text-neutral-400">
        {t('notFound.body')}
      </p>
      <Link
        href={`/${locale}/app/listings`}
        className="mt-8 inline-flex items-center gap-2 rounded-full bg-sand-200 px-5 py-2.5 text-[14px] font-medium text-neutral-950 transition active:scale-[0.98] hover:bg-sand-100"
      >
        {t('notFound.cta')}
      </Link>
    </section>
  );
}

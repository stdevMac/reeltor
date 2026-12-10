import Link from 'next/link';
import { getLocale, getTranslations, setRequestLocale } from 'next-intl/server';

// Next.js supports metadata on not-found files; without it the tab keeps the
// marketing layout's default title on a 404.
export async function generateMetadata() {
  const locale = await getLocale();
  const t = await getTranslations({ locale, namespace: 'notFound' });
  return { title: t('title'), robots: { index: false, follow: false } };
}

// Branded, locale-aware not-found page. Next.js falls through to this
// whenever a descendant of /[locale] calls notFound() — replaces the
// framework default (white-on-system-sans), which felt like a broken
// site rather than a "page moved" moment.
export default async function LocaleNotFound() {
  const locale = await getLocale();
  setRequestLocale(locale);
  const t = await getTranslations({ locale, namespace: 'notFound' });
  return (
    <main className="grid min-h-[100dvh] place-items-center px-6 py-20">
      <div className="max-w-[58ch] text-center">
        <div className="text-[11.5px] font-medium uppercase tracking-[0.1em] text-neutral-400">
          {t('label')}
        </div>
        <h1 className="mt-6 font-display text-[34px] font-semibold leading-[1.1] tracking-tighter text-neutral-50 md:text-[44px]">
          {t('title')}
        </h1>
        <p className="mx-auto mt-5 max-w-[48ch] text-[15px] leading-relaxed text-neutral-400">
          {t('body')}
        </p>
        <div className="mt-10 flex flex-wrap items-center justify-center gap-3">
          <Link
            href={`/${locale}`}
            className="inline-flex min-h-11 items-center rounded-full bg-sand-200 px-5 py-2.5 text-[14px] font-medium text-neutral-950 transition hover:bg-sand-100 active:scale-[0.98]"
          >
            {t('homeCta')}
          </Link>
        </div>
      </div>
    </main>
  );
}

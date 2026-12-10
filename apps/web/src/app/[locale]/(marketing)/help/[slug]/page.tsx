import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { ArrowLeft, ArrowRight } from '@phosphor-icons/react/dist/ssr';
import { APP_CARD } from '@/components/app-chrome';
import { MarketingShellNav } from '../../_components/marketing-shell-nav';
import { MarketingFooter } from '../../_components/marketing-footer';
import { buildLocaleAlternates, publicHostName } from '@/lib/public-url';
import { buildPublicOpenGraph, PUBLIC_ROBOTS } from '@/lib/seo-og';
import { articleJsonLd, breadcrumbJsonLd, serializeJsonLd } from '@/lib/structured-data';
import { HELP_SLUGS, getHelpArticle, getHelpArticles, helpHref } from '@/content/help';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';

export const revalidate = 3600;

export function generateStaticParams(): { slug: string }[] {
  return HELP_SLUGS.map((slug) => ({ slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}): Promise<Metadata> {
  const { locale, slug } = await params;
  setRequestLocale(locale);
  const [article, instance] = [
    getHelpArticle(locale, slug),
    await getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ];
  if (!article) return {};
  const brand = instance.companyName || instance.productName || 'Realtor';
  const alternates = buildLocaleAlternates(locale, `/help/${article.slug}`);
  return {
    title: article.title,
    description: article.summary,
    alternates,
    openGraph: {
      title: `${article.title} · ${brand}`,
      description: article.summary,
      url: alternates.canonical,
      type: 'article',
      // No `images` here: the sibling opengraph-image.tsx supplies the card,
      // and an explicit images array would take precedence over it.
      ...buildPublicOpenGraph(locale, brand),
    },
    robots: { index: true, follow: true, ...PUBLIC_ROBOTS },
    twitter: {
      card: 'summary_large_image',
      title: article.title,
      description: article.summary,
    },
  };
}

export default async function HelpArticlePage({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}) {
  const { locale, slug } = await params;
  setRequestLocale(locale);
  const article = getHelpArticle(locale, slug);
  if (!article) notFound();
  const [t, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'help' }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const brand = instance.companyName || instance.productName || 'Realtor';
  const catalog = getHelpArticles(locale);
  const host = `https://${publicHostName()}`;
  const articleUrl = `${host}/${locale}/help/${article.slug}`;
  const articleLd = serializeJsonLd(
    articleJsonLd({
      headline: article.title,
      description: article.summary,
      url: articleUrl,
      inLanguage: locale,
      publisherName: brand,
      publisherUrl: host,
    }),
  );
  const breadcrumbLd = serializeJsonLd(
    breadcrumbJsonLd([
      { name: brand, url: `${host}/${locale}` },
      { name: t('indexTitle'), url: `${host}/${locale}/help` },
      { name: article.title, url: articleUrl },
    ]),
  );

  return (
    <main id="main-content" tabIndex={-1} className="relative focus-visible:outline-none">
      <script
        type="application/ld+json"
        // eslint-disable-next-line react/no-danger
        dangerouslySetInnerHTML={{ __html: articleLd }}
      />
      <script
        type="application/ld+json"
        // eslint-disable-next-line react/no-danger
        dangerouslySetInnerHTML={{ __html: breadcrumbLd }}
      />
      {await MarketingShellNav({ locale })}

      <article className="mx-auto max-w-[760px] px-6 py-24">
        <Link
          href={`/${locale}/help`}
          className="-my-2 inline-flex min-h-9 items-center gap-1.5 text-xs font-medium text-neutral-400 transition-colors duration-150 ease-out hover:text-neutral-100"
        >
          <ArrowLeft size={14} weight="bold" aria-hidden="true" />
          {t('backToIndex')}
        </Link>
        <h1 className="mt-6 font-display text-3xl font-semibold leading-tight tracking-tight text-neutral-50">
          {article.title}
        </h1>
        <p className="mt-4 text-base leading-relaxed text-neutral-400">
          {article.summary}
        </p>

        {article.sections.map((section) => (
          <section key={section.heading} className="mt-10">
            <h2 className="font-display text-xl font-semibold tracking-tight text-neutral-100">
              {section.heading}
            </h2>
            <p className="mt-3 text-base leading-relaxed text-neutral-300">
              {section.body}
            </p>
          </section>
        ))}

        {article.related.length > 0 && (
          <section className="mt-14 border-t border-white/[0.06] pt-8">
            <h2 className="text-xs font-medium text-neutral-400">
              {t('related')}
            </h2>
            <ul className="mt-3 grid gap-1">
              {article.related.map((related) => (
                <li key={related}>
                  <Link
                    href={helpHref(locale, related)}
                    className="inline-flex min-h-9 items-center text-base text-sand-100 underline decoration-white/20 underline-offset-4 hover:decoration-sand-300/60"
                  >
                    {catalog[related].title}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className={`${APP_CARD} mt-14`}>
          <h2 className="text-base font-medium text-neutral-100">
            {t('stillStuckTitle')}
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-neutral-400">
            {t('stillStuckBody')}
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2">
            <Link
              href={`/${locale}/help`}
              className="inline-flex min-h-9 items-center gap-1.5 text-sm font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100"
            >
              {t('backToIndex')}
              <ArrowRight size={14} weight="bold" aria-hidden="true" />
            </Link>
          </div>
        </section>
      </article>
      {await MarketingFooter({ locale, maxWidthClass: 'max-w-[760px]' })}
    </main>
  );
}

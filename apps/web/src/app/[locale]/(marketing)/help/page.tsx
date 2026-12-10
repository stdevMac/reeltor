import Link from 'next/link';
import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Reveal } from '../_components/scroll-reveal';
import { MarketingShellNav } from '../_components/marketing-shell-nav';
import { MarketingFooter } from '../_components/marketing-footer';
import { buildLocaleAlternates } from '@/lib/public-url';
import { buildPublicOpenGraph } from '@/lib/seo-og';
import { HELP_SLUGS, getHelpArticles, helpHref } from '@/content/help';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';

// Content-only page: no session, no DB. Revalidated hourly like the marketing
// home so a copy change ships without a rebuild.
export const revalidate = 3600;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  setRequestLocale(locale);
  const [t, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'help' }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const brand = instance.productName || 'Realtor';
  const title = t('metaTitle');
  const description = t('metaDescription', { brand });
  const alternates = buildLocaleAlternates(locale, '/help');
  return {
    title,
    description,
    alternates,
    openGraph: {
      title: `${title} · ${brand}`,
      description,
      url: alternates.canonical,
      type: 'website',
      // No `images` here: the sibling opengraph-image.tsx supplies the card,
      // and an explicit images array would take precedence over it.
      ...buildPublicOpenGraph(locale, instance.companyName || brand),
    },
    // The sibling opengraph-image.tsx renders a per-page card; large-image
    // twitter cards are what surface it on X/LinkedIn-style unfurls.
    twitter: { card: 'summary_large_image', title, description },
  };
}

export default async function HelpIndexPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations({ locale, namespace: 'help' });
  const articles = getHelpArticles(locale);

  return (
    <main id="main-content" tabIndex={-1} className="relative focus-visible:outline-none">
      {await MarketingShellNav({ locale })}

      <section className="mx-auto max-w-[820px] px-6 py-24">
        <Reveal>
          <h1 className="font-display text-3xl font-semibold leading-tight tracking-tight text-neutral-50 md:text-4xl">
            {t('indexTitle')}
          </h1>
          <p className="mt-4 max-w-[62ch] text-base leading-relaxed text-neutral-400">
            {t('indexIntro')}
          </p>
        </Reveal>

        <ul className="mt-12 grid gap-4">
          {HELP_SLUGS.map((slug, i) => {
            const article = articles[slug];
            return (
              <li
                key={slug}
                className="fade-up"
                style={i > 0 ? { animationDelay: `${0.04 * i}s` } : undefined}
              >
                <Link
                  href={helpHref(locale, slug)}
                  className="block rounded-2xl border border-white/[0.08] bg-surface p-6 transition-colors duration-150 ease-out hover:border-white/[0.16] hover:bg-surface-elevated"
                >
                  <span className="block text-base font-medium text-neutral-100">
                    {article.title}
                  </span>
                  <span className="mt-2 block text-sm leading-relaxed text-neutral-400">
                    {article.summary}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </section>
      {await MarketingFooter({ locale, maxWidthClass: 'max-w-[820px]' })}
    </main>
  );
}

import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { APP_BADGE } from '@/components/app-chrome';
import { Reveal } from '../_components/scroll-reveal';
import { MarketingShellNav } from '../_components/marketing-shell-nav';
import { MarketingFooter } from '../_components/marketing-footer';
import { buildLocaleAlternates } from '@/lib/public-url';
import { buildPublicOpenGraph } from '@/lib/seo-og';
import { MARKETING_OG_IMAGE } from '../_components/marketing-og';
import { linkifyContactEmails } from '@/lib/linkify-contact-email';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';

// Dynamic rendering so runtime white-label branding and support email stay live.
export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  setRequestLocale(locale);
  const [t, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'legal.terms' }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const brand = instance.productName || 'Realtor';
  const title = t('metaTitle');
  const description = t('metaDescription', { brand });
  const canonical = buildLocaleAlternates(locale, '/terms').canonical;
  return {
    title,
    description,
    alternates: buildLocaleAlternates(locale, '/terms'),
    openGraph: {
      title: `${title} · ${brand}`,
      description,
      url: canonical,
      type: 'website',
      images: [MARKETING_OG_IMAGE],
      ...buildPublicOpenGraph(locale),
    },
    twitter: {
      card: 'summary_large_image',
      title: `${title} · ${brand}`,
      description,
      images: [MARKETING_OG_IMAGE.url],
    },
  };
}

export default async function TermsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const [t, tc, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'legal.terms' }),
    getTranslations({ locale, namespace: 'legal.common' }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const brand = instance.productName || 'Realtor';
  // The operator's own document replaces this one wherever it is linked from.
  if (instance.legalTermsUrl) redirect(instance.legalTermsUrl);
  const supportEmail = instance.supportEmail ?? tc('adminFallback');

  return (
    <main id="main-content" tabIndex={-1} className="relative focus-visible:outline-none">
      {/* Shared marketing chrome. Legal pages stay force-static — no session. */}
      {await MarketingShellNav({ locale })}

      {/* Article column — width + typography per the sprint doc. */}
      <article className="mx-auto max-w-[820px] px-6 py-24">
        <Reveal>
          <span className={APP_BADGE}>
            {t('eyebrow')}
          </span>
          <h1 className="font-display mt-5 text-balance text-3xl font-semibold leading-tight tracking-tight text-neutral-50 md:text-4xl">
            {t('h1')}
          </h1>
        </Reveal>

        <Reveal delay={0.06}>
          <p className="mt-8 text-base leading-relaxed text-neutral-200">
            {t('intro', { brand })}
          </p>
        </Reveal>

        <Reveal delay={0.08}>
          <section className="mt-14">
            <h2 className="font-display text-2xl font-semibold tracking-tight text-neutral-50">
              {t('whoWeAreH2')}
            </h2>
            <p className="mt-4 text-base leading-relaxed text-neutral-200">
              {linkifyContactEmails(t('whoWeAreBody', { brand, supportEmail }))}
            </p>
          </section>
        </Reveal>

        <Reveal delay={0.08}>
          <section className="mt-12">
            <h2 className="font-display text-2xl font-semibold tracking-tight text-neutral-50">
              {t('serviceH2')}
            </h2>
            <p className="mt-4 text-base leading-relaxed text-neutral-200">
              {t('serviceBody', { brand })}
            </p>
          </section>
        </Reveal>

        <Reveal delay={0.08}>
          <section className="mt-12">
            <h2 className="font-display text-2xl font-semibold tracking-tight text-neutral-50">
              {t('obligationsH2')}
            </h2>
            <h3 className="mt-6 text-lg font-medium text-neutral-100">
              {t('obligationsH3Listings')}
            </h3>
            <p className="mt-3 text-base leading-relaxed text-neutral-200">
              {t('obligationsListingsBody', { brand })}
            </p>
            <h3 className="mt-6 text-lg font-medium text-neutral-100">
              {t('obligationsH3Pii')}
            </h3>
            <p className="mt-3 text-base leading-relaxed text-neutral-200">
              {t('obligationsPiiBody', { brand })}
            </p>
            <h3 className="mt-6 text-lg font-medium text-neutral-100">
              {t('obligationsH3Account')}
            </h3>
            <p className="mt-3 text-base leading-relaxed text-neutral-200">
              {t('obligationsAccountBody')}
            </p>
          </section>
        </Reveal>

        <Reveal delay={0.08}>
          <section className="mt-12">
            <h2 className="font-display text-2xl font-semibold tracking-tight text-neutral-50">
              {t('creditsH2')}
            </h2>
            <p className="mt-4 text-base leading-relaxed text-neutral-200">
              {t('creditsBody', { brand })}
            </p>
          </section>
        </Reveal>

        <Reveal delay={0.08}>
          <section className="mt-12">
            <h2 className="font-display text-2xl font-semibold tracking-tight text-neutral-50">
              {t('taxH2')}
            </h2>
            <p className="mt-4 text-base leading-relaxed text-neutral-200">
              {t('taxBody')}
            </p>
          </section>
        </Reveal>

        <Reveal delay={0.08}>
          <section className="mt-12">
            <h2 className="font-display text-2xl font-semibold tracking-tight text-neutral-50">
              {t('terminationH2')}
            </h2>
            <p className="mt-4 text-base leading-relaxed text-neutral-200">
              {t('terminationBody')}
            </p>
          </section>
        </Reveal>

        <Reveal delay={0.08}>
          <section className="mt-12">
            <h2 className="font-display text-2xl font-semibold tracking-tight text-neutral-50">
              {t('governingLawH2')}
            </h2>
            <p className="mt-4 text-base leading-relaxed text-neutral-200">
              {linkifyContactEmails(t('governingLawBody', { brand, supportEmail }))}
            </p>
          </section>
        </Reveal>

        <Reveal delay={0.08}>
          <section className="mt-12">
            <h2 className="font-display text-2xl font-semibold tracking-tight text-neutral-50">
              {t('contactH2')}
            </h2>
            <p className="mt-4 text-base leading-relaxed text-neutral-200">
              {linkifyContactEmails(t('contactBody', { supportEmail }))}
            </p>
          </section>
        </Reveal>

        <Reveal delay={0.1}>
          <p className="mt-16 text-xs font-medium text-neutral-400">
            <time dateTime={tc('lastUpdatedIso')}>{tc('lastUpdated')}</time>
          </p>
        </Reveal>
      </article>

      {await MarketingFooter({ locale, maxWidthClass: 'max-w-[820px]' })}
    </main>
  );
}

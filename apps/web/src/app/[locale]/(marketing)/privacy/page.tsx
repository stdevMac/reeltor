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
    getTranslations({ locale, namespace: 'legal.privacy' }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const brand = instance.productName || 'Realtor';
  const title = t('metaTitle');
  const description = t('metaDescription', { brand });
  const canonical = buildLocaleAlternates(locale, '/privacy').canonical;
  return {
    title,
    description,
    alternates: buildLocaleAlternates(locale, '/privacy'),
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

export default async function PrivacyPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const [t, tc, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'legal.privacy' }),
    getTranslations({ locale, namespace: 'legal.common' }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const brand = instance.productName || 'Realtor';
  // The operator's own document replaces this one wherever it is linked from.
  if (instance.legalPrivacyUrl) redirect(instance.legalPrivacyUrl);
  const supportEmail = instance.supportEmail ?? tc('adminFallback');

  return (
    <main id="main-content" tabIndex={-1} className="relative focus-visible:outline-none">
      {await MarketingShellNav({ locale })}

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
              {t('dataH2')}
            </h2>
            <h3 className="mt-6 text-lg font-medium text-neutral-100">
              {t('dataH3Account')}
            </h3>
            <p className="mt-3 text-base leading-relaxed text-neutral-200">
              {t('dataAccountBody')}
            </p>
            <h3 className="mt-6 text-lg font-medium text-neutral-100">
              {t('dataH3Buyer')}
            </h3>
            <p className="mt-3 text-base leading-relaxed text-neutral-200">
              {t('dataBuyerBody')}
            </p>
            <h3 className="mt-6 text-lg font-medium text-neutral-100">
              {t('dataH3Payments')}
            </h3>
            <p className="mt-3 text-base leading-relaxed text-neutral-200">
              {t('dataPaymentsBody', { brand })}
            </p>
          </section>
        </Reveal>

        <Reveal delay={0.08}>
          <section className="mt-12">
            <h2 className="font-display text-2xl font-semibold tracking-tight text-neutral-50">
              {t('whyH2')}
            </h2>
            <p className="mt-4 text-base leading-relaxed text-neutral-200">
              {t('whyBody')}
            </p>
          </section>
        </Reveal>

        <Reveal delay={0.08}>
          <section className="mt-12">
            <h2 className="font-display text-2xl font-semibold tracking-tight text-neutral-50">
              {t('retentionH2')}
            </h2>
            <p className="mt-4 text-base leading-relaxed text-neutral-200">
              {t('retentionBody')}
            </p>
          </section>
        </Reveal>

        <Reveal delay={0.08}>
          <section className="mt-12">
            <h2 className="font-display text-2xl font-semibold tracking-tight text-neutral-50">
              {t('thirdPartiesH2')}
            </h2>
            <p className="mt-4 text-base leading-relaxed text-neutral-200">
              {t('thirdPartiesBody', { brand })}
            </p>
            <ul className="mt-4 list-disc space-y-2 pl-6 text-base leading-relaxed text-neutral-200 marker:text-neutral-500">
              <li>{t('thirdPartiesItemGoogleAuth')}</li>
              <li>{t('thirdPartiesItemStripe')}</li>
              <li>{t('thirdPartiesItemResend', { brand })}</li>
              <li>{t('thirdPartiesItemR2')}</li>
              <li>{t('thirdPartiesItemVeo')}</li>
              <li>{t('thirdPartiesItemElevenLabs')}</li>
              <li>{t('thirdPartiesItemKapso')}</li>
              <li>{t('thirdPartiesItemMeta')}</li>
              <li>{t('thirdPartiesItemAi')}</li>
            </ul>
            <p className="mt-4 text-base leading-relaxed text-neutral-200">
              {t('thirdPartiesFooter')}
            </p>
            <p className="mt-4 text-base leading-relaxed text-neutral-200">
              {t('aiProcessingNote')}
            </p>
          </section>
        </Reveal>

        <Reveal delay={0.08}>
          <section className="mt-12">
            <h2 className="font-display text-2xl font-semibold tracking-tight text-neutral-50">
              {t('complianceH2')}
            </h2>
            <p className="mt-4 text-base leading-relaxed text-neutral-200">
              {t('complianceBody', { brand })}
            </p>
          </section>
        </Reveal>

        <Reveal delay={0.08}>
          <section className="mt-12">
            <h2 className="font-display text-2xl font-semibold tracking-tight text-neutral-50">
              {t('rightsH2')}
            </h2>
            <h3 className="mt-6 text-lg font-medium text-neutral-100">
              {t('rightsH3Export')}
            </h3>
            <p className="mt-3 text-base leading-relaxed text-neutral-200">
              {t('rightsExportBody')}
            </p>
            <h3 className="mt-6 text-lg font-medium text-neutral-100">
              {t('rightsH3Deletion')}
            </h3>
            <p className="mt-3 text-base leading-relaxed text-neutral-200">
              {linkifyContactEmails(t('rightsDeletionBody', { supportEmail }))}
            </p>
            <h3 className="mt-6 text-lg font-medium text-neutral-100">
              {t('rightsH3Correction')}
            </h3>
            <p className="mt-3 text-base leading-relaxed text-neutral-200">
              {t('rightsCorrectionBody')}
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

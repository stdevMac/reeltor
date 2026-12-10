import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { DEMO_AGENT_SLUG } from '@reeltor/listings';
import { loadAgentProfilePage } from '@/lib/public-page-loaders';
import { AgentProfileView } from '@/components/public/agent-profile-view';
import { buildDemoCtaConfig } from '@/lib/demo-cta-config';
import { buildDemoAgentCopy } from '@/lib/demo-agent-copy';
import { buildLocaleAlternates } from '@/lib/public-url';
import { buildPublicOpenGraph, PUBLIC_ROBOTS } from '@/lib/seo-og';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';

type Translator = Awaited<ReturnType<typeof getTranslations>>;

// ISR — serve a cached HTML shell and refresh in the background. Kept under
// the 3600s R2 presign TTL so a cached page never ships an expired photo URL.
export const revalidate = 1800; // < 3600s R2 presign TTL

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  setRequestLocale(locale);
  const [t, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'demo' }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const brand = instance.productName || 'Realtor';
  const title = t('bannerTitle', { brand });
  const description = t('bannerBody');
  const alternates = buildLocaleAlternates(locale, '/demo');
  return {
    title,
    description,
    alternates,
    openGraph: {
      title,
      description,
      url: alternates.canonical,
      ...buildPublicOpenGraph(locale),
    },
    robots: { index: true, follow: true, ...PUBLIC_ROBOTS },
    twitter: { card: 'summary_large_image', title, description },
  };
}

export default async function DemoHubPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const [tListings, tPublic, tDemo, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'listings' }),
    getTranslations({ locale, namespace: 'publicSite' }),
    getTranslations({ locale, namespace: 'demo' }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const brand = instance.productName || 'Realtor';
  const res = await loadAgentProfilePage({
    slug: DEMO_AGENT_SLUG,
    includeDemo: true,
    locale,
    tPublic,
  });
  if (res.kind !== 'ok') {
    const tTry = await getTranslations({ locale, namespace: 'try' });
    return (
      <main className="min-h-screen bg-neutral-950 text-neutral-50">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between px-5 py-5">
          <Link href={`/${locale}`} className="text-[15px] font-semibold">
            {brand}
          </Link>
          <nav className="flex items-center gap-4 text-[13px] text-neutral-400">
            <Link href={`/${locale}/sign-in`} className="transition hover:text-neutral-100">
              {tTry('navSignIn')}
            </Link>
          </nav>
        </div>

        <section className="mx-auto max-w-[760px] px-5 pb-16 pt-16 text-center">
          <p className="mx-auto mb-4 inline-flex rounded-full border border-sand-300/25 bg-sand-300/[0.06] px-3 py-1 text-[11px] font-medium uppercase tracking-[0.12em] text-sand-200">
            {tTry('badge')}
          </p>
          <h1 className="text-[36px] font-semibold leading-tight sm:text-[52px]">
            {tTry('title')}
          </h1>
          <p className="mx-auto mt-5 max-w-[58ch] text-[15px] leading-relaxed text-neutral-400 sm:text-[17px]">
            {tTry('subtitle', { brand })}
          </p>
          <div className="mt-8">
            <Link
              href={`/${locale}/sign-up`}
              className="inline-flex min-h-11 items-center justify-center rounded-xl bg-sand-200 px-6 py-3 text-[15px] font-semibold text-neutral-950 transition hover:bg-sand-100"
            >
              {tTry('endCta')}
            </Link>
          </div>
        </section>
      </main>
    );
  }
  return (
    <AgentProfileView
      data={res.data}
      locale={locale}
      slug={DEMO_AGENT_SLUG}
      t={{ listings: tListings, public: tPublic }}
      demo={buildDemoCtaConfig(locale, tDemo)}
      demoAgentCopy={buildDemoAgentCopy(tDemo)}
      brand={brand}
    />
  );
}

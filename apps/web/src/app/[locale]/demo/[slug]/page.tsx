import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { DEMO_AGENT_SLUG, getDemoListingBySlug, publicListingTitle } from '@reeltor/listings';
import { applyDemoListingLocaleCopy } from '@/lib/demo-listing-locale';
import { formatPrice } from '@/lib/format-price';
import { loadListingDetailPage } from '@/lib/public-page-loaders';
import { ListingDetailView } from '@/components/public/listing-detail-view';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';
import { buildDemoCtaConfig } from '@/lib/demo-cta-config';
import { buildDemoAgentCopy } from '@/lib/demo-agent-copy';
import { turnstileLang } from '@/lib/turnstile-lang';
import { env } from '@/env';
import { buildLocaleAlternates } from '@/lib/public-url';
import { buildPublicOpenGraph } from '@/lib/seo-og';

// ISR — serve a cached HTML shell and refresh in the background. Kept under
// the 3600s R2 presign TTL so a cached page never ships an expired photo URL.
export const revalidate = 1800; // < 3600s R2 presign TTL

function decodeRouteSlug(slug: string): string {
  try {
    return decodeURIComponent(slug);
  } catch {
    return slug;
  }
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}): Promise<Metadata> {
  const { locale, slug } = await params;
  setRequestLocale(locale);
  // Demo listing detail pages are intentionally noindex + absent from the
  // sitemap. Still set a self-referencing canonical + og:url so shares and
  // crawlers do not inherit the root layout homepage absolute URL (audit F-023).
  const t = await getTranslations({ locale, namespace: 'demo' });
  // Per-listing title so shared demo links preview as the property, not as a
  // generic "Demo listing". Falls back to the generic label when the row is
  // missing (the page itself 404s in that case).
  const listing = await getDemoListingBySlug(DEMO_AGENT_SLUG, decodeRouteSlug(slug)).catch(
    () => null,
  );
  const localized = listing ? applyDemoListingLocaleCopy(listing, locale) : null;
  const title = localized
    ? [
        publicListingTitle(localized, locale),
        localized.priceCents !== null
          ? formatPrice(localized.priceCents, localized.currency, locale, localized.operationType)
          : null,
        t('listingMetaTitle'),
      ]
        .filter(Boolean)
        .join(' · ')
    : t('listingMetaTitle');
  const description = localized?.descriptionLong
    ? localized.descriptionLong.slice(0, 200)
    : t('bannerBody');
  const alternates = buildLocaleAlternates(locale, `/demo/${slug}`);
  return {
    title,
    description,
    alternates,
    openGraph: {
      title,
      description,
      url: alternates.canonical,
      type: 'article',
      ...buildPublicOpenGraph(locale),
    },
    robots: { index: false, follow: true },
    twitter: { card: 'summary_large_image', title, description },
  };
}

export default async function DemoListingPage({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}) {
  const { locale, slug } = await params;
  const listingSlug = decodeRouteSlug(slug);
  setRequestLocale(locale);
  const [tListings, tPublic, tPublicListing, tDemo, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'listings' }),
    getTranslations({ locale, namespace: 'publicSite' }),
    getTranslations({ locale, namespace: 'publicListing' }),
    getTranslations({ locale, namespace: 'demo' }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const res = await loadListingDetailPage({
    slug: DEMO_AGENT_SLUG,
    listingSlug,
    locale,
    includeDemo: true,
    // A public prospect is never the demo owner — passing null guarantees
    // isOwnerView=false (we never call auth() on this surface).
    sessionUserId: null,
    tPublic,
  });
  if (res.kind !== 'ok') notFound();
  return (
    <ListingDetailView
      data={res.data}
      locale={locale}
      slug={DEMO_AGENT_SLUG}
      listingSlug={listingSlug}
      t={{ listings: tListings, public: tPublic, publicListing: tPublicListing }}
      env={{
        turnstileSiteKey: null,
        turnstileLang: turnstileLang(locale),
      }}
      demo={buildDemoCtaConfig(locale, tDemo, listingSlug)}
      demoAgentCopy={buildDemoAgentCopy(tDemo)}
      brand={instance.productName || 'Realtor'}
      aiConfigured={instance.capabilities.ai}
    />
  );
}

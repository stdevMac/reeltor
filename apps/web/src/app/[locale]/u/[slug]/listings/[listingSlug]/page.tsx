import { notFound, permanentRedirect } from 'next/navigation';
import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import {
  getListingPublicBySlug,
  getPublicAgentProfile,
  getReadyVideoForListing,
  publicListingTitle,
  resolveAgentSlugLookup,
} from '@reeltor/listings';
import { demoAgentPublicRedirect } from '@/lib/demo-catalogue-media';
import { formatPrice } from '@/lib/format-price';
import { buildLocaleAlternates } from '@/lib/public-url';
import { buildPublicOpenGraph, PUBLIC_ROBOTS } from '@/lib/seo-og';
import { env } from '@/env';
import { turnstileLang } from '@/lib/turnstile-lang';
import { loadListingDetailPage } from '@/lib/public-page-loaders';
import { ListingDetailView } from '@/components/public/listing-detail-view';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';

// ISR — serve a cached HTML shell and refresh in the background. Kept under
// the 3600s R2 presign TTL so a cached page never ships an expired photo URL.
// Owner-view analytics skip happens client-side (ViewTracker + session-status)
// so this page can stay off `auth()` / dynamic rendering.
export const revalidate = 1800; // < 3600s R2 presign TTL

// Track 08 — per-listing OG/Twitter metadata. The 1200×630 hero-photo
// card is rendered by the co-located opengraph-image.tsx /
// twitter-image.tsx route segments; here we only declare the title +
// description (which appears under the image in WA / iMessage previews)
// and flip the twitter card to summary_large_image so the larger
// composition actually renders.
export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string; slug: string; listingSlug: string }>;
}): Promise<Metadata> {
  const { locale, slug, listingSlug } = await params;
  setRequestLocale(locale);
  const [agent, listing, instance] = await Promise.all([
    getPublicAgentProfile(slug),
    getListingPublicBySlug(slug, listingSlug),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const brand = instance.companyName || instance.productName || 'Realtor';
  if (!agent || !listing) {
    return { title: { absolute: brand }, robots: { index: false } };
  }

  const video = await getReadyVideoForListing(listing.id);

  const titleText = publicListingTitle(listing, locale);
  const priceText =
    listing.priceCents !== null
      ? formatPrice(listing.priceCents, listing.currency, locale, listing.operationType)
      : null;
  const title = priceText
    ? `${titleText} · ${priceText} · ${agent.displayName}`
    : `${titleText} · ${agent.displayName}`;
  const description = listing.descriptionLong
    ? listing.descriptionLong.slice(0, 200)
    : `${titleText} · ${agent.displayName} · ${brand}`;

  const ogVideos = video?.streamableUrl
    ? [{ url: video.streamableUrl, type: 'text/html' as const }]
    : undefined;

  // Consolidate canonical equity onto `/p/<publicSlug>` when available so
  // search engines and AI answer engines do not index two competing URLs for
  // the exact same property.
  const canonicalPath = listing.publicSlug
    ? `/p/${listing.publicSlug}`
    : `/u/${slug}/listings/${listingSlug}`;
  const alternates = buildLocaleAlternates(locale, canonicalPath);

  return {
    title,
    description,
    alternates,
    openGraph: {
      title,
      description,
      type: 'article',
      url: alternates.canonical,
      ...(ogVideos ? { videos: ogVideos } : {}),
      ...buildPublicOpenGraph(locale, brand),
    },
    robots: { index: true, follow: true, ...PUBLIC_ROBOTS },
    twitter: { card: 'summary_large_image', title, description },
  };
}

export default async function PublicListingPage({
  params,
}: {
  params: Promise<{ locale: string; slug: string; listingSlug: string }>;
}) {
  const { locale, slug, listingSlug } = await params;
  setRequestLocale(locale);
  // Demo listings only resolve under /demo/[slug]. /u/reeltor-demo/listings/*
  // 404s because isDemo rows are excluded — recover old WA/share links.
  const demoRedirect = demoAgentPublicRedirect(locale, slug, listingSlug);
  if (demoRedirect) permanentRedirect(demoRedirect);
  const [tListings, tPublic, tPublicListing, tBooking, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'listings' }),
    getTranslations({ locale, namespace: 'publicSite' }),
    getTranslations({ locale, namespace: 'publicListing' }),
    getTranslations({ locale, namespace: 'booking' }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);

  const res = await loadListingDetailPage({
    slug,
    listingSlug,
    locale,
    includeDemo: false,
    sessionUserId: null,
    tPublic,
  });
  if (res.kind === 'notFound') {
    // The agent changed their address: links shared before still work.
    const moved = await resolveAgentSlugLookup(slug);
    if (moved?.movedFrom) {
      permanentRedirect(`/${locale}/u/${moved.canonicalSlug}/listings/${listingSlug}`);
    }
    notFound();
  }

  return (
    <ListingDetailView
      data={res.data}
      locale={locale}
      slug={slug}
      listingSlug={listingSlug}
      t={{ listings: tListings, public: tPublic, publicListing: tPublicListing }}
      brand={instance.productName || 'Realtor'}
      aiConfigured={instance.capabilities.ai}
      env={{
        turnstileSiteKey: null,
        turnstileLang: turnstileLang(locale),
      }}
      bookingCta={
        res.data.listing.acceptsViewings &&
        res.data.listing.status === 'active' &&
        res.data.listing.publicSlug
          ? {
              href: `/${locale}/p/${res.data.listing.publicSlug}/book`,
              label: tBooking('bookViewing'),
            }
          : null
      }
    />
  );
}

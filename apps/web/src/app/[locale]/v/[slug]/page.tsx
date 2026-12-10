import { cache } from 'react';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { ArrowRight } from '@phosphor-icons/react/dist/ssr';
import {
  getPublicVideoBySlug,
  getListingByPublicSlug,
  listPublicListingPhotos,
  getMarketProfile,
  resolveMarket,
  computePricePerArea,
} from '@reeltor/listings';
import { publicDownload } from '@reeltor/storage-notify/r2';
import { publicCoverUrl } from '@/lib/public-cover';
import { formatPrice } from '@/lib/format-price';
import { formatAreaUnit } from '@/lib/format-area';
import { buildLocaleAlternates, publicHostName } from '@/lib/public-url';
import { buildPublicOpenGraph, PUBLIC_ROBOTS } from '@/lib/seo-og';
import { VideoJsonLd } from '../../u/[slug]/listings/[listingSlug]/_video-jsonld';
import { TrackPageView } from './_components/track-page-view';
import { VideoPlayerV } from './_components/video-player-v';
import { PublicFooter, publicFooterLegal } from '@/components/public/public-footer';
import { AgentAvatar } from '@/components/public/agent-avatar';
import { buildWaUrl } from '@/lib/wa-deep-link';
import { LISTING_CARD, LISTING_EYEBROW } from '@/components/public/listing-chrome';
import { WhatsAppGlyph } from '@/components/public/whatsapp-glyph';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';

// ISR — serve a cached HTML shell and refresh in the background. Kept under the
// 3600s R2 presign TTL so a cached page never ships an expired master-video /
// avatar / thumbnail URL (those presigned URLs are baked into the player HTML
// AND the VideoObject JSON-LD contentUrl). Matches /p and /u.
export const revalidate = 1800; // < 3600s R2 presign TTL

// Read the DB directly instead of self-fetching this page's own HTTP API.
// cache() dedupes the loader so generateMetadata + the body share ONE DB read
// per render (the previous fetch(cache:'no-store') ran the full query twice).
// The loader returns raw R2 keys; presigning (master video + avatar) and the
// area-unit resolution happen here so @reeltor/listings keeps no pipeline dep.
// Wrap the whole loader (DB read + presigning + area-unit resolution) in
// cache() so generateMetadata and the body dedupe to a single execution.
const getVideoData = cache(async (slug: string) => {
  const data = await getPublicVideoBySlug(slug);
  if (!data) return null;

  // Presign the master video URL (prefer a hosted streamable embed when set).
  let videoUrl: string | null = null;
  if (data.streamableUrl) {
    videoUrl = data.streamableUrl;
  } else if (data.masterR2Key) {
    try {
      videoUrl = await publicDownload(data.masterR2Key, 3600);
    } catch (err) {
      // The video IS the page — log a presign failure so a blank player isn't
      // served as a silent 200 (mirrors the API route's handling).
      console.error('[public-video] master presign failed', {
        slug,
        key: data.masterR2Key,
        err,
      });
    }
  }

  let avatarUrl: string | null = null;
  if (data.avatarR2Key) {
    try {
      avatarUrl = await publicDownload(data.avatarR2Key, 3600);
    } catch (err) {
      console.error('[public-video] avatar presign failed', {
        slug,
        key: data.avatarR2Key,
        err,
      });
    }
  }

  const areaUnit = getMarketProfile(
    resolveMarket(data.listing.market, data.listing.agentMarket),
  ).areaUnit;

  // Thumbnail for VideoObject JSON-LD — use a stable permanent public cover URL
  // so crawlers never hit an expired 1-hour presigned S3 link.
  let thumbnailUrl: string | null = null;
  if (data.listing.publicSlug) {
    try {
      const listing = await getListingByPublicSlug(data.listing.publicSlug);
      if (listing) {
        const photos = await listPublicListingPhotos(
          listing.agentSlug,
          listing.slug,
        );
        if (photos[0]) {
          thumbnailUrl = `https://${publicHostName()}${publicCoverUrl(listing.id, photos[0].r2Key, 960)}`;
        }
      }
    } catch {
      thumbnailUrl = null;
    }
  }

  return {
    videoUrl,
    createdAt: data.createdAt,
    thumbnailUrl,
    listing: { ...data.listing, areaUnit },
    agent: { ...data.agent, avatarUrl },
    viewCount: data.viewCount,
  };
});

// ───────────────────────────────────────────────────────────────────────────────
// OG metadata
// ───────────────────────────────────────────────────────────────────────────────

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}): Promise<Metadata> {
  const { locale, slug } = await params;
  setRequestLocale(locale);
  const [t, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'videoPage' }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const brand = instance.productName || 'Realtor';
  const data = await getVideoData(slug);
  // Suffixless: the root layout's title.template ('%s · Realtor') appends the
  // brand once at render, so a literal '… · Realtor' here would double it.
  if (!data) return { title: t('metaTitleFallback'), robots: { index: false } };

  const address = data.listing?.address as string | undefined;
  const title = address
    ? t('metaTitleFmt', { address })
    : t('metaTitleFallback');
  const description = t('metaDescription', { brand });

  return {
    title,
    description,
    alternates: buildLocaleAlternates(locale, `/v/${slug}`),
    openGraph: {
      title,
      description,
      type: 'video.other',
      // Track the same host as the canonical/hreflang alternates (derived from
      // publicHostName/APP_URL) so og:url doesn't diverge from canonical in prod.
      url: `https://${publicHostName()}/${locale}/v/${slug}`,
      ...buildPublicOpenGraph(locale, instance.companyName || brand),
    },
    robots: { index: true, follow: true, ...PUBLIC_ROBOTS },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
    },
  };
}

// ───────────────────────────────────────────────────────────────────────────────
// Page
// ───────────────────────────────────────────────────────────────────────────────

export default async function PublicVideoPage({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}) {
  const { locale, slug } = await params;
  setRequestLocale(locale);
  const [t, tPublic, tListings, tBooking, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'videoPage' }),
    getTranslations({ locale, namespace: 'publicSite' }),
    getTranslations({ locale, namespace: 'listings' }),
    getTranslations({ locale, namespace: 'booking' }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const brand = instance.productName || 'Realtor';
  const data = await getVideoData(slug);

  if (!data) notFound();

  const { videoUrl, listing, agent, viewCount: _viewCount } = data;

  // (a) Structured price: prefer priceCents from the listing row; fall back to
  //     the legacy free-form string; render nothing when both are absent.
  const priceText: string | null =
    listing.priceCents != null
      ? formatPrice(listing.priceCents, listing.currency ?? 'USD', locale)
      : (listing.price || null);

  // Area unit follows the listing's market (m² for AR/BR, ft² for US/UAE),
  // resolved server-side via getMarketProfile/resolveMarket. The real
  // market-less default lives in markets.ts (DEFAULT_MARKET = 'AR' → m²); this
  // page-level `?? 'm2'` is just a belt-and-suspenders mirror of that, not the
  // source of truth.
  const areaUnit: 'm2' | 'sqft' = listing.areaUnit === 'sqft' ? 'sqft' : 'm2';
  const areaSymbol = areaUnit === 'sqft' ? 'ft²' : 'm²';
  // Per-area valuation — the comparison stat buyers scan for. Computed in the
  // market's unit (price ÷ ft² for US/UAE, price ÷ m² for AR/BR) via the shared
  // helper, which also enforces the sale-only guard (a monthly-rent ÷ area
  // "valuation" is nonsensical) — keeping /v and /p from drifting apart.
  const pricePerAreaCents = computePricePerArea({
    priceCents: listing.priceCents,
    areaM2: listing.sqm,
    areaUnit,
    operationType: listing.operationType,
  });
  const pricePerAreaText: string | null =
    pricePerAreaCents != null
      ? formatPrice(pricePerAreaCents, listing.currency ?? 'USD', locale)
      : null;

  // (c/d) CTA: WhatsApp(business) > agent profile link > hidden. The account
  //       email is never exposed on this indexable public surface.
  const agentSlug = (agent.agentSlug as string | null | undefined) ?? null;
  const phone = (agent.phone as string | null | undefined) ?? null;

  // Same listing-anchored prefill the listing page uses: the address gives the
  // buyer a ready first message, and the `[#slug]` token lets the wa-runner tie
  // the conversation to this exact listing instead of guessing from context.
  const videoName = listing.address || t('metaTitleFallback');
  const ctaHref: string | null = phone
    ? buildWaUrl({
        phoneE164: phone,
        message: listing.slug
          ? tPublic('waCta.prefillListing', {
              agent: agent.displayName,
              address: videoName,
              url: `https://${publicHostName()}/${locale}/v/${slug}`,
              slug: listing.slug,
            })
          : tPublic('waCta.prefillProfile', {
              agent: agent.displayName,
              url: `https://${publicHostName()}/${locale}/v/${slug}`,
              brand,
            }),
      })
    : agentSlug
      ? `/${locale}/u/${agentSlug}`
      : null;
  const isWaCta = Boolean(ctaHref?.includes('wa.me'));

  // The phone/WhatsApp branch deep-links to a chat (wa.me), so a "schedule a
  // viewing" verb mislabeled it — use the chat-accurate contactAgent label.
  // The profile-link branch keeps visitProfile.
  const ctaLabel: string = agentSlug && !phone ? t('visitProfile') : t('contactAgent');

  // VideoObject JSON-LD — emitted only when a real thumbnail (the linked
  // listing's first photo) exists; Google requires a thumbnailUrl. name falls
  // back to a generic tour title when the listing has no public address.

  return (
    <main className="min-h-screen bg-canvas text-neutral-100">
      {data.thumbnailUrl && (
        <VideoJsonLd
          video={{
            name: videoName,
            description: t('metaDescription', { brand }),
            thumbnailUrl: data.thumbnailUrl,
            uploadDate: data.createdAt.toISOString(),
            ...(videoUrl ? { contentUrl: videoUrl } : {}),
            encodingFormat: 'video/mp4',
            embedUrl: `https://${publicHostName()}/${locale}/v/${slug}`,
          }}
        />
      )}
      <div className="mx-auto max-w-3xl px-4 py-12">

        {/* ── Video Player — single mute toggle, no native controls ── */}
        {videoUrl ? (
          <VideoPlayerV
            videoUrl={videoUrl}
            muteLabel={t('muteVideo')}
            unmuteLabel={t('unmuteVideo')}
            playLabel={t('playVideo')}
            pauseLabel={t('pauseVideo')}
            aiBadgeLabel={tPublic('aiVideoBadge')}
          />
        ) : (
          // The video IS the page. When the master presign fails (or a 'ready'
          // row is missing its master key/streamable URL) show a framed
          // placeholder instead of a blank slot, so the page never reads as
          // broken. Brand palette only — no purple/blue glow.
          <div className="grid aspect-[9/16] max-h-[70vh] w-full place-items-center rounded-2xl border border-white/[0.08] bg-surface px-6 text-center">
            <p className="max-w-[40ch] text-balance text-sm leading-relaxed text-sand-200">
              {t('videoUnavailable')}
            </p>
          </div>
        )}

        {/* ── Listing Details ── */}
        <div className="mt-8">
          <h1 className="font-display text-3xl font-semibold leading-tight tracking-tight text-neutral-50 md:text-4xl">
            {listing.address}
          </h1>
          {priceText && (
            <p className="mt-2 font-display text-2xl font-semibold tabular-nums tracking-tight text-sand-200">
              {priceText}
              {pricePerAreaText && (
                <>
                  {' '}
                  <span className="ml-2 font-mono text-sm tabular-nums text-neutral-400">
                    {pricePerAreaText} /{areaSymbol}
                  </span>
                </>
              )}
            </p>
          )}
          {(listing.beds || listing.baths || listing.sqm) && (
            <p className="mt-2 font-mono text-sm tabular-nums text-neutral-400">
              {[
                listing.beds && `${listing.beds} ${tListings('field.beds')}`,
                listing.baths && `${listing.baths} ${tListings('field.baths')}`,
                listing.sqm && formatAreaUnit(listing.sqm, areaUnit, locale),
              ]
                .filter(Boolean)
                .join('  ·  ')}
            </p>
          )}
          {listing.publicSlug && (
            <Link
              href={`/${locale}/p/${listing.publicSlug}`}
              className={`mt-4 inline-flex min-h-10 items-center gap-1.5 ${LISTING_EYEBROW} text-sand-200 underline-offset-4 transition-colors duration-150 ease-out hover:text-sand-100 hover:underline`}
            >
              <span>{t('viewFullListing')}</span>
              <ArrowRight size={13} aria-hidden="true" />
            </Link>
          )}
        </div>

        {/* ── Agent Card ── */}
        <div className={`mt-10 flex items-center gap-5 ${LISTING_CARD}`}>
          <AgentAvatar
            name={agent.displayName ?? ''}
            src={agent.avatarUrl}
            className="h-16 w-16 bg-surface-elevated text-2xl font-semibold text-sand-200 ring-1 ring-white/[0.08]"
          />
          <div className="min-w-0">
            {agentSlug ? (
              <Link
                href={`/${locale}/u/${agentSlug}`}
                className="text-base font-semibold text-neutral-50 underline-offset-4 hover:underline sm:text-lg"
              >
                {agent.displayName}
              </Link>
            ) : (
              <p className="text-base font-semibold text-neutral-50 sm:text-lg">{agent.displayName}</p>
            )}
            {agent.brandName && (
              <p className="mt-0.5 text-sm text-neutral-400">{agent.brandName}</p>
            )}
          </div>
        </div>

        {/* ── CTA — hidden entirely when no contact route is available ── */}
        {(ctaHref ||
          (listing.status === 'active' &&
            listing.acceptsViewings &&
            listing.publicSlug)) && (
          <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            {ctaHref && (
              <a
                href={ctaHref}
                {...(isWaCta ? { target: '_blank' as const, rel: 'noopener' } : {})}
                className={
                  isWaCta
                    ? 'inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-[#15803d] px-8 py-3.5 text-sm font-semibold text-white transition-colors duration-150 ease-out hover:bg-[#166534] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 sm:text-base'
                    : 'inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-sand-200 px-8 py-3.5 text-sm font-semibold text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 sm:text-base'
                }
              >
                {isWaCta ? <WhatsAppGlyph /> : null}
                {ctaLabel}
              </a>
            )}
            {listing.status === 'active' &&
              listing.acceptsViewings &&
              listing.publicSlug && (
                <Link
                  href={`/${locale}/p/${listing.publicSlug}/book`}
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-white/[0.14] bg-surface-elevated px-8 py-3.5 text-sm font-semibold text-neutral-100 transition-colors duration-150 ease-out hover:border-white/[0.22] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 sm:text-base"
                >
                  {tBooking('bookViewing')}
                </Link>
              )}
          </div>
        )}

        {/* ── Footer ── */}
        <PublicFooter
          homeHref={`/${locale}`}
          brand={brand}
          whatIs={tPublic('footer.whatIs', { brand })}
          poweredBy={tPublic('poweredBy', { brand })}
          rights={tPublic('footer.rights', {
            year: new Date().getFullYear(),
            brand,
          })}
          className="pb-12"
          legal={publicFooterLegal(locale, {
            terms: tPublic('footer.terms'),
            privacy: tPublic('footer.privacy'),
          })}
        />
      </div>

      <TrackPageView slug={slug} />
    </main>
  );
}

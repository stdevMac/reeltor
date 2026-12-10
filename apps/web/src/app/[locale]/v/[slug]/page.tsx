import { cache } from 'react';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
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
import { LISTING_EYEBROW } from '@/components/public/listing-chrome';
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
          <div className="grid aspect-[9/16] max-h-[70vh] w-full place-items-center rounded-[20px] border border-white/[0.06] bg-black px-6 text-center">
            <p className="max-w-[40ch] text-balance text-[14px] leading-relaxed text-sand-200">
              {t('videoUnavailable')}
            </p>
          </div>
        )}

        {/* ── Listing Details ── */}
        <div className="mt-8">
          <h1 className="font-display text-[28px] font-semibold leading-tight tracking-tight text-neutral-50 md:text-[34px]">
            {listing.address}
          </h1>
          {priceText && (
            <p className="mt-2 font-display text-[22px] font-semibold tracking-tight text-sand-200">
              {priceText}
              {pricePerAreaText && (
                <>
                  {' '}
                  <span className="ml-2 text-[14px] text-neutral-400">
                    {pricePerAreaText} /{areaSymbol}
                  </span>
                </>
              )}
            </p>
          )}
          {(listing.beds || listing.baths || listing.sqm) && (
            <p className="mt-2 text-[14px] text-neutral-400">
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
              className={`mt-4 inline-flex items-center gap-1 ${LISTING_EYEBROW} text-sand-300 underline-offset-4 transition hover:underline`}
            >
              {t('viewFullListing')} →
            </Link>
          )}
        </div>

        {/* ── Agent Card ── */}
        <div className="mt-10 flex items-center gap-5 rounded-[20px] border border-sand-200/[0.12] bg-white/[0.03] p-6 glass-edge">
          <AgentAvatar
            name={agent.displayName ?? ''}
            src={agent.avatarUrl}
            className="h-16 w-16 bg-white/[0.06] text-2xl font-semibold text-sand-200 ring-1 ring-white/[0.08]"
          />
          <div className="min-w-0">
            {agentSlug ? (
              <Link
                href={`/${locale}/u/${agentSlug}`}
                className="text-[17px] font-semibold text-neutral-50 underline-offset-4 hover:underline"
              >
                {agent.displayName}
              </Link>
            ) : (
              <p className="text-[17px] font-semibold text-neutral-50">{agent.displayName}</p>
            )}
            {agent.brandName && (
              <p className="mt-0.5 text-[13px] text-neutral-400">{agent.brandName}</p>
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
                    ? 'inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-[#15803d] px-8 py-3.5 text-[15px] font-semibold text-white transition hover:bg-[#166534] active:scale-[0.98]'
                    : 'inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-sand-300 px-8 py-3.5 text-[15px] font-semibold text-neutral-950 transition hover:bg-sand-200 active:scale-[0.98]'
                }
              >
                {isWaCta ? (
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" />
                  </svg>
                ) : null}
                {ctaLabel}
              </a>
            )}
            {listing.status === 'active' &&
              listing.acceptsViewings &&
              listing.publicSlug && (
                <Link
                  href={`/${locale}/p/${listing.publicSlug}/book`}
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-white/20 bg-white/[0.05] px-8 py-3.5 text-[15px] font-semibold text-neutral-100 transition hover:bg-white/[0.10] active:scale-[0.98]"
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

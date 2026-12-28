import { cache } from 'react';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { ArrowRight } from '@phosphor-icons/react/dist/ssr';
import {
  getPublicVideoBySlug,
  getListingByPublicSlug,
  getReadyVideoForListing,
  listPublicListingPhotosById,
  getMarketProfile,
  resolveMarket,
  computePricePerArea,
} from '@reeltor/listings';
import { publicDownload } from '@reeltor/storage-notify/r2';
import { publicCoverUrl } from '@/lib/public-cover';
import { formatPrice } from '@/lib/format-price';
import { formatAreaUnit } from '@/lib/format-area';
import { buildLocaleAlternates, publicHostName, publicOrigin } from '@/lib/public-url';
import { buildPublicOpenGraph, PUBLIC_ROBOTS } from '@/lib/seo-og';
import { VideoJsonLd } from '../../u/[slug]/listings/[listingSlug]/_video-jsonld';
import { TrackPageView } from './_components/track-page-view';
import { VideoPlayerV } from './_components/video-player-v';
import { ShareListingButton } from '@/components/public/share-listing-button';
import { ShareListingWithBeacon } from '../../p/[slug]/_event-beacons';
import {
  OpenChatCtaButton,
  TrackedVideoCtaLink,
} from '@/components/public/tracked-cta';
import { ListingChat } from '@/components/public/listing-chat';
import { PublicFooter, publicFooterLegal } from '@/components/public/public-footer';
import { AgentAvatar } from '@/components/public/agent-avatar';
import { buildWaUrl } from '@/lib/wa-deep-link';
import { turnstileLang } from '@/lib/turnstile-lang';
import {
  buildTelegramDeepLink,
  resolveIsAiVideo,
  telegramBotOf,
} from '@/lib/public-page-loaders';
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
const getVideoData = cache(async (slug: string, locale: string) => {
  const data = await getPublicVideoBySlug(slug, locale);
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
  // so crawlers never hit an expired 1-hour presigned S3 link. Also grab live
  // listing identity + video engine metadata when available.
  let thumbnailUrl: string | null = null;
  let listingId: string | null = null;
  let listingSlug: string | null = data.listing.slug ?? null;
  let agentWebChatAiEnabled = true;
  let readyVideoForBadge: { id?: string | null; listingMeta?: { videoEngine?: unknown } | null } | null = null;
  if (data.listing.publicSlug) {
    try {
      const listing = await getListingByPublicSlug(data.listing.publicSlug);
      if (listing) {
        listingId = listing.id;
        listingSlug = listing.slug;
        agentWebChatAiEnabled = listing.agentWebChatAiEnabled ?? true;
        const [photos, readyVideo] = await Promise.all([
          listPublicListingPhotosById(listing.id),
          typeof getReadyVideoForListing === 'function'
            ? getReadyVideoForListing(listing.id).catch(() => null)
            : Promise.resolve(null),
        ]);
        if (photos[0]) {
          thumbnailUrl = `${publicOrigin()}${publicCoverUrl(listing.id, photos[0].r2Key, 960)}`;
        }
        readyVideoForBadge = readyVideo;
      }
    } catch {
      thumbnailUrl = null;
    }
  }

  return {
    videoUrl,
    createdAt: data.createdAt,
    thumbnailUrl,
    listingId,
    listingSlug,
    agentWebChatAiEnabled,
    readyVideoForBadge,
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
  const data = await getVideoData(slug, locale);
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
      url: `${publicOrigin()}/${locale}/v/${slug}`,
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
  const [t, tPublic, tListings, tBooking, tPublicListing, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'videoPage' }),
    getTranslations({ locale, namespace: 'publicSite' }),
    getTranslations({ locale, namespace: 'listings' }),
    getTranslations({ locale, namespace: 'booking' }),
    getTranslations({ locale, namespace: 'publicListing' }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const brand = instance.productName || 'Realtor';
  const data = await getVideoData(slug, locale);

  if (!data) notFound();

  const { videoUrl, listing, agent, viewCount: _viewCount } = data;
  const isAiVideo = await resolveIsAiVideo(
    data.readyVideoForBadge,
    instance.capabilities.videoEngine,
  );
  const telegramUsername = await telegramBotOf(
    (agent.agentSlug as string | null | undefined) ?? null,
  ).catch(() => null);
  const telegramUrl = telegramUsername
    ? buildTelegramDeepLink(telegramUsername, data.listingSlug ?? slug)
    : null;
  const videoShareUrl = `${publicOrigin()}/${locale}/v/${slug}`;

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
  // A sold or rented home is no longer to be asked about: lead to the others.
  const isClosed = listing.status === 'sold' || listing.status === 'rented';
  const phone = isClosed ? null : ((agent.phone as string | null | undefined) ?? null);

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
              url: `${publicOrigin()}/${locale}/v/${slug}`,
              slug: listing.slug,
            })
          : tPublic('waCta.prefillProfile', {
              agent: agent.displayName,
              url: `${publicOrigin()}/${locale}/v/${slug}`,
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
  const ctaLabel: string = isClosed
    ? tPublic('seeAgentActiveListings', { agent: agent.displayName ?? brand })
    : agentSlug && !phone
      ? t('visitProfile')
      : t('contactAgent');
  const canChat = Boolean(
    data.listingId && data.listingSlug && listing.status === 'active',
  );
  const canBook = Boolean(
    listing.status === 'active' &&
      listing.acceptsViewings &&
      listing.publicSlug,
  );
  const hasMobileBar = Boolean(ctaHref || canChat || canBook);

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
            embedUrl: `${publicOrigin()}/${locale}/v/${slug}`,
          }}
        />
      )}
      <div className="mx-auto max-w-3xl px-4 py-12">

        {/* ── Video Player — single mute toggle, no native controls ── */}
        {videoUrl ? (
          <VideoPlayerV
            videoUrl={videoUrl}
            videoSlug={slug}
            muteLabel={t('muteVideo')}
            unmuteLabel={t('unmuteVideo')}
            playLabel={t('playVideo')}
            pauseLabel={t('pauseVideo')}
            aiBadgeLabel={isAiVideo ? tPublic('aiVideoBadge') : null}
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
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <h1 className="min-w-0 flex-1 font-display text-3xl font-semibold leading-tight tracking-tight text-neutral-50 md:text-4xl">
              {videoName}
            </h1>
            {data.listingId ? (
              <ShareListingWithBeacon
                listingId={data.listingId}
                url={videoShareUrl}
                title={videoName}
                labels={{ share: t('share'), copied: t('shareCopied') }}
              />
            ) : (
              <ShareListingButton
                url={videoShareUrl}
                title={videoName}
                labels={{ share: t('share'), copied: t('shareCopied') }}
              />
            )}
          </div>
          {isClosed && (
            <p className="mt-3 inline-flex rounded-full border border-amber-300/30 bg-amber-300/10 px-3 py-1 text-xs font-semibold text-amber-100">
              {tListings(`status.${listing.status}`)}
            </p>
          )}
          {priceText && (
            <p className="mt-2 font-display text-2xl font-semibold tabular-nums tracking-tight text-sand-200">
              {priceText}
              {listing.priceCents != null && listing.operationType === 'rent' && (
                <span className="ml-2 font-sans text-sm font-normal text-neutral-400">
                  {tPublicListing('perMonth')}
                </span>
              )}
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
        {(ctaHref || canChat || canBook || (telegramUrl && listing.status === 'active')) && (
          <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            {canChat && !isWaCta && (
              <OpenChatCtaButton
                listingId={data.listingId}
                label={t('askAboutProperty')}
                data-testid="video-open-chat-cta"
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-sand-200 px-8 py-3.5 text-sm font-semibold text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 sm:text-base"
              />
            )}
            {ctaHref && (
              <TrackedVideoCtaLink
                href={ctaHref}
                videoSlug={slug}
                isWaCta={isWaCta}
                className={
                  isWaCta
                    ? 'inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-[#15803d] px-8 py-3.5 text-sm font-semibold text-white transition-colors duration-150 ease-out hover:bg-[#166534] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 sm:text-base'
                    : canChat
                      ? 'inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-white/[0.14] bg-surface-elevated px-8 py-3.5 text-sm font-semibold text-neutral-100 transition-colors duration-150 ease-out hover:border-white/[0.22] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 sm:text-base'
                      : 'inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-sand-200 px-8 py-3.5 text-sm font-semibold text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 sm:text-base'
                }
              >
                {isWaCta ? <WhatsAppGlyph /> : null}
                {ctaLabel}
              </TrackedVideoCtaLink>
            )}
            {canBook && (
              <Link
                href={`/${locale}/p/${listing.publicSlug}/book`}
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-white/[0.14] bg-surface-elevated px-8 py-3.5 text-sm font-semibold text-neutral-100 transition-colors duration-150 ease-out hover:border-white/[0.22] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 sm:text-base"
              >
                {tBooking('bookViewing')}
              </Link>
            )}
            {telegramUrl && listing.status === 'active' && (
              <a
                href={telegramUrl}
                target="_blank"
                rel="noopener"
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-white/[0.14] bg-surface-elevated px-8 py-3.5 text-sm font-semibold text-neutral-100 transition-colors duration-150 ease-out hover:border-white/[0.22] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 sm:text-base"
              >
                {tPublic('telegramCta.label')}
              </a>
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
          className={hasMobileBar ? 'pb-32 md:pb-12' : 'pb-12'}
          legal={publicFooterLegal(locale, {
            terms: tPublic('footer.terms'),
            privacy: tPublic('footer.privacy'),
          })}
        />
      </div>

      {/* ── Sticky mobile bottom bar ── */}
      {hasMobileBar && (
        <div
          data-cookie-consent-avoid-bottom="true"
          data-testid="video-mobile-cta"
          className="fixed inset-x-0 bottom-0 z-40 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-white/[0.08] bg-canvas/95 px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] backdrop-blur-md md:hidden"
        >
          {priceText && (
            <div className="min-w-0 max-w-full">
              <div className="truncate font-display text-base font-semibold tabular-nums tracking-tight text-sand-200">
                {priceText}
              </div>
              {listing.operationType === 'rent' && (
                <div className="text-xs text-neutral-400">{tPublicListing('perMonth')}</div>
              )}
            </div>
          )}
          {/* On a narrow phone the buttons take a line of their own. */}
          <div className="flex min-w-0 flex-1 basis-60 items-stretch gap-2">
            {canBook && (
              <Link
                href={`/${locale}/p/${listing.publicSlug}/book`}
                className="inline-flex min-h-11 min-w-0 flex-1 items-center justify-center rounded-full border border-white/[0.14] bg-surface-elevated px-3 py-1.5 text-center leading-tight text-sm font-semibold text-neutral-100 transition-colors duration-150 ease-out hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
              >
                {tBooking('bookViewing')}
              </Link>
            )}
            {ctaHref && isWaCta ? (
              <TrackedVideoCtaLink
                href={ctaHref}
                videoSlug={slug}
                isWaCta
                className="inline-flex min-h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-full bg-[#15803d] px-3 py-1.5 text-center leading-tight text-sm font-semibold text-white transition-colors duration-150 ease-out hover:bg-[#166534] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
              >
                <WhatsAppGlyph />
                {ctaLabel}
              </TrackedVideoCtaLink>
            ) : canChat ? (
              <OpenChatCtaButton
                listingId={data.listingId}
                label={t('askAboutProperty')}
                data-testid="video-mobile-open-chat-cta"
                className="inline-flex min-h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-full bg-sand-200 px-3 py-1.5 text-center leading-tight text-sm font-semibold text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
              />
            ) : ctaHref ? (
              <TrackedVideoCtaLink
                href={ctaHref}
                videoSlug={slug}
                className="inline-flex min-h-11 min-w-0 flex-1 items-center justify-center rounded-full bg-sand-200 px-3 py-1.5 text-center leading-tight text-sm font-semibold text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
              >
                {ctaLabel}
              </TrackedVideoCtaLink>
            ) : null}
          </div>
        </div>
      )}

      {canChat && data.listingId && data.listingSlug && (
        <ListingChat
          listingId={data.listingId}
          listingSlug={data.listingSlug}
          agentName={agent.displayName ?? brand}
          waUrl={isWaCta ? ctaHref : null}
          turnstileSiteKey={null}
          turnstileLang={turnstileLang(locale)}
          locale={locale}
          avoidMobileBottomBar={hasMobileBar}
          labels={{
            bubble: tPublicListing('chat.bubble'),
            close: tPublicListing('chat.close'),
            greeting: data.agentWebChatAiEnabled && instance.capabilities.ai
              ? tPublicListing('chat.greeting', { agent: agent.displayName ?? brand })
              : tPublicListing('chat.greetingAiOff', { agent: agent.displayName ?? brand }),
            placeholder: tPublicListing('chat.placeholder'),
            send: tPublicListing('chat.send'),
            verifying: tPublicListing('chat.verifying'),
            verificationFailed: tPublicListing('chat.verificationFailed'),
            verificationRetry: tPublicListing('chat.verificationRetry'),
            captureTitle: tPublicListing('chat.captureTitle'),
            captureTitleNoWa: tPublicListing('chat.captureTitleNoWa'),
            captureBody: tPublicListing('chat.captureBody', {
              agent: agent.displayName ?? brand,
            }),
            continueWa: tPublicListing('chat.continueWa'),
            error: tPublicListing('chat.error'),
            typing: tPublicListing('chat.typing'),
            captureNamePlaceholder: tPublicListing('chat.captureNamePlaceholder'),
            capturePhonePlaceholder: tPublicListing('chat.capturePhonePlaceholder'),
            capturePhonePlaceholderNoWa: tPublicListing('chat.capturePhonePlaceholderNoWa'),
            captureSubmit: tPublicListing('chat.captureSubmit'),
            captureSubmitNoWa: tPublicListing('chat.captureSubmitNoWa'),
            captureInvalidPhone: tPublicListing('chat.captureInvalidPhone'),
            captureKeepAsking: tPublicListing('chat.captureKeepAsking'),
            aiEnhancedBadge: tPublic('aiEnhancedBadge'),
            remainingLabel: tPublicListing('chat.remaining', { count: '{count}' }),
          }}
        />
      )}

      <TrackPageView slug={slug} />
    </main>
  );
}

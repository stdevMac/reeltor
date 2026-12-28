import { amenityLabels } from '@reeltor/i18n';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import ReactDOM from 'react-dom';
import type { ReactNode } from 'react';
import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import {
  getListingByPublicSlug,
  getReadyVideoForListing,
  listPublicListingPhotosById,
  publicListingTitle,
  DEMO_AGENT_SLUG,
  getMarketProfile,
  resolveMarket,
  computePricePerArea,
} from '@reeltor/listings';
import { publicDownload } from '@reeltor/storage-notify/r2';
import { publicPhotoSrcSet, publicPhotoUrl } from '@/lib/public-cover';
import { formatPrice } from '@/lib/format-price';
import { formatAreaUnit } from '@/lib/format-area';
import { AgentAvatar } from '@/components/public/agent-avatar';
import { buildWaUrl } from '@/lib/wa-deep-link';
import { buildLocaleAlternates, publicOrigin } from '@/lib/public-url';
import { buildPublicOpenGraph, PUBLIC_ROBOTS } from '@/lib/seo-og';
import { Bed, Bathtub, Car, Ruler } from '@phosphor-icons/react/dist/ssr';
import { ViewTracker } from './_view-tracker';
import { BackArrow } from '@/components/public/back-arrow';
import {
  OpenChatCtaButton,
  TrackedWhatsAppLink,
} from '@/components/public/tracked-cta';
import {
  buildTelegramDeepLink,
  loadOtherActiveListings,
  resolveIsAiVideo,
  telegramBotOf,
} from '@/lib/public-page-loaders';
// Reuse the canonical-route JSON-LD emitter so the short-URL /p page ships the
// same schema.org RealEstateListing block (price/beds/baths rich card). It was
// emitted on /u/.../listings/... but not here — the short URL is the one agents
// actually share, so it was the variant missing rich results.
import { ListingJsonLd } from '../../u/[slug]/listings/[listingSlug]/_jsonld';
import { VideoJsonLd } from '../../u/[slug]/listings/[listingSlug]/_video-jsonld';
import { BreadcrumbJsonLd } from '../../u/[slug]/listings/[listingSlug]/_breadcrumb-jsonld';
import { VideoHero } from './_video-hero';
import { PhotoGallery, type GalleryPhoto } from './_photo-gallery';
import { PhotoHero } from './_photo-hero';
import { ShareListingWithBeacon } from './_event-beacons';
import { MapBlock } from '@/components/public/map-block';
import { MortgageCalculator } from '@/components/public/mortgage-calculator';
import { ListingChat } from '@/components/public/listing-chat';
import { PublicFooter, publicFooterLegal } from '@/components/public/public-footer';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';
import { env } from '@/env';
import { turnstileLang } from '@/lib/turnstile-lang';
import {
  AgentTrustSignals,
  hasAgentTrustSignals,
  type AgentTrustFields,
} from '@/components/public/agent-trust-signals';
import { publicListingHeadline } from '@/lib/public-listing-headline';
import { buildDemoAgentCopy } from '@/lib/demo-agent-copy';
import { supportsMortgageEstimate } from '@/lib/mortgage-estimate';
import {
  LISTING_CARD,
  LISTING_EYEBROW,
  LISTING_MEDIA_BADGE,
} from '@/components/public/listing-chrome';
import { WhatsAppGlyph } from '@/components/public/whatsapp-glyph';

// ───────────────────────────────────────────────────────────────────────────────
// Metadata
// ───────────────────────────────────────────────────────────────────────────────

interface Props {
  params: Promise<{ locale: string; slug: string }>;
}

// ISR — serve a cached HTML shell and refresh in the background. Kept under
// the 3600s R2 presign TTL so a cached page never ships an expired photo URL.
export const revalidate = 1800; // < 3600s R2 presign TTL

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale, slug } = await params;
  setRequestLocale(locale);
  const [listing, instance] = await Promise.all([
    getListingByPublicSlug(slug),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const brand = instance.companyName || instance.productName || 'Realtor';
  if (!listing) return { title: { absolute: brand }, robots: { index: false } };
  const safeTitle = publicListingTitle(listing, locale);
  const headline = publicListingHeadline({
    disposition: listing.disposition,
    neighborhood: listing.neighborhood,
    fallbackTitle: safeTitle,
  });
  const price = listing.priceCents
    ? formatPrice(listing.priceCents, listing.currency, locale, listing.operationType)
    : null;
  const title = price ? `${headline} · ${price}` : headline;
  const description = listing.descriptionLong?.slice(0, 150) ?? title;
  const baseAlternates = buildLocaleAlternates(locale, `/p/${slug}`);
  const origin = publicOrigin();
  return {
    title,
    description,
    alternates: {
      ...baseAlternates,
      types: {
        'text/markdown': `${origin}/api/public/listings/${encodeURIComponent(slug)}/markdown`,
        'application/json': `${origin}/api/public/listings/${encodeURIComponent(slug)}`,
      },
    },
    openGraph: {
      title,
      description,
      type: 'article',
      // og:url tracks the page's self-referencing canonical (same host as the
      // hreflang alternates) so it doesn't fall back to the layout's homepage url.
      url: baseAlternates.canonical,
      ...buildPublicOpenGraph(locale, brand),
    },
    robots: { index: true, follow: true, ...PUBLIC_ROBOTS },
    twitter: { card: 'summary_large_image', title, description },
  };
}

// ───────────────────────────────────────────────────────────────────────────────
// Page
// ───────────────────────────────────────────────────────────────────────────────

export default async function PublicListingShortPage({ params }: Props) {
  const { locale, slug } = await params;
  setRequestLocale(locale);
  const [t, tListings, tPublic, tBooking, tDemo, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'publicListing' }),
    getTranslations({ locale, namespace: 'listings' }),
    getTranslations({ locale, namespace: 'publicSite' }),
    getTranslations({ locale, namespace: 'booking' }),
    getTranslations({ locale, namespace: 'demo' }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const brand = instance.productName || 'Realtor';
  const listing = await getListingByPublicSlug(slug);
  if (!listing) notFound();

  // Area unit follows the listing's market (falling back to the agent's
  // workspace market), NOT the viewer's URL locale — an AR listing stays in m²
  // whether opened at /en or /es-AR.
  const areaUnit = getMarketProfile(
    resolveMarket(listing.market, listing.agentMarket),
  ).areaUnit;
  // Per-area unit symbol mirrors the area chips (m² for AR/BR, ft² for US/UAE).
  // Used by the price-per-area stat below so the unit can never desync from the
  // area value's unit (the old static `perSqm` i18n key was always "/m²").
  const areaSymbol = areaUnit === 'sqft' ? 'ft²' : 'm²';

  const [video, rawPhotos, telegramUsername, otherListings] = await Promise.all([
    getReadyVideoForListing(listing.id),
    listPublicListingPhotosById(listing.id),
    telegramBotOf(listing.agentSlug).catch(() => null),
    loadOtherActiveListings({
      agentSlug: listing.agentSlug,
      excludeListingId: listing.id,
      limit: 3,
      agentMarket: listing.agentMarket,
      locale,
    }).catch(() => []),
  ]);
  const telegramUrl = telegramUsername
    ? buildTelegramDeepLink(telegramUsername, listing.slug)
    : null;
  const isAiVideo = video
    ? await resolveIsAiVideo(video, instance.capabilities.videoEngine)
    : false;

  // Always through the public photo resizer (WebP, 480/960/1600): originals are
  // multi-MB and may carry the GPS position of a hidden address.
  const photos: GalleryPhoto[] = rawPhotos.map((p) => ({
    id: p.id,
    url: publicPhotoUrl(listing.id, p.id, p.r2Key, 1600),
    thumbUrl: publicPhotoUrl(listing.id, p.id, p.r2Key, 480),
    srcSet: publicPhotoSrcSet(listing.id, p.id, p.r2Key),
    caption: p.caption,
    roomTag: p.roomTag,
    isAiEnhanced: p.isAiEnhanced,
  }));

  // Presign video R2 key. A presign failure must degrade to "no video" (the
  // page still renders — photos, details, agent card) instead of 500-ing the
  // whole listing. Mirrors how /v try/catches its master presign.
  let videoUrl: string | null = null;
  if (video?.masterR2Key) {
    try {
      videoUrl = await publicDownload(video.masterR2Key, 3600);
    } catch (err) {
      console.error('[public-listing] master presign failed', {
        slug,
        key: video.masterR2Key,
        err,
      });
    }
  }

  const hasVideo = !!(video?.streamableUrl || videoUrl);
  const posterUrl = photos[0]?.url ?? null;

  // Preload the LCP image (the video poster / first photo) so the browser
  // starts fetching it from the document <head> before the hero markup
  // streams in. The hero <img> also carries fetchPriority="high".
  const heroUrl = posterUrl;
  if (heroUrl) ReactDOM.preload(heroUrl, { as: 'image', fetchPriority: 'high' });

  // Address / headline — publicListingTitle is the only safe source;
  // it never falls back to the private addressFull field.
  const listingAddress = publicListingTitle(listing, locale);
  const headline = publicListingHeadline({
    disposition: listing.disposition,
    neighborhood: listing.neighborhood,
    fallbackTitle: listingAddress,
  });
  // Subline shown under the title. The headline already carries the
  // neighborhood when a disposition is present, so in that case the subline
  // adds the city; otherwise it carries the neighborhood (+ city).
  const cityPart = listing.agentCity ?? null;
  const locationLine = listing.disposition
    ? cityPart
    : listing.neighborhood
      ? `${listing.neighborhood}${cityPart ? `, ${cityPart}` : ''}`
      : null;
  // Classification badge overlaid on the hero — the operation type
  // (Venta / Alquiler / Temporal), the headline fact buyers scan for first.
  const operationLabel = listing.operationType
    ? tListings(`operationType.${listing.operationType}` as 'operationType.sale')
    : null;

  // Price
  const priceText = listing.priceCents
    ? formatPrice(listing.priceCents, listing.currency ?? 'USD', locale)
    : null;
  // Price per area unit — only meaningful for SALES when both price and area
  // are present and area isn't trivially small. The shared helper folds in the
  // sale-only guard and the market-aware divisor (price ÷ ft² for US/UAE,
  // price ÷ m² for AR/BR) so /p and /v can't drift apart.
  const pricePerAreaCents = computePricePerArea({
    priceCents: listing.priceCents,
    areaM2: listing.m2,
    areaUnit,
    operationType: listing.operationType,
  });
  const pricePerAreaText =
    pricePerAreaCents != null
      ? formatPrice(pricePerAreaCents, listing.currency ?? 'USD', locale)
      : null;

  // WhatsApp deep-link. Same prefill as the /u listing page: a sentence the
  // buyer would actually send (not the old "Enviar mensaje — ..." UI-label
  // mashup), plus the KB-1 [#slug] anchor the runner extracts to pin the
  // conversation to THIS listing. The anchor resolves against listings.slug,
  // not the public slug.
  const publicPageUrl = `${publicOrigin()}/${locale}/p/${slug}`;
  const waUrl = listing.agentWhatsappE164
    ? buildWaUrl({
        phoneE164: listing.agentWhatsappE164,
        message: tPublic('waCta.prefillListing', {
          agent: listing.agentDisplayName,
          address: listingAddress,
          url: publicPageUrl,
          slug: listing.slug,
        }),
      })
    : null;

  // Presign agent avatar
  let agentAvatarUrl: string | null = null;
  if (listing.agentAvatarR2Key) {
    try {
      agentAvatarUrl = await publicDownload(listing.agentAvatarR2Key, 3600);
    } catch {
      agentAvatarUrl = null;
    }
  }

  // Room tag labels for photo gallery chip filters
  const roomTagLabels: Record<string, string> = {
    general: tListings('roomTag.general'),
    kitchen: tListings('roomTag.kitchen'),
    bathroom: tListings('roomTag.bathroom'),
    bedroom: tListings('roomTag.bedroom'),
    living: tListings('roomTag.living'),
    dining: tListings('roomTag.dining'),
    balcony: tListings('roomTag.balcony'),
    hallway: tListings('roomTag.hallway'),
    exterior: tListings('roomTag.exterior'),
    pool: tListings('roomTag.pool'),
    garage: tListings('roomTag.garage'),
    laundry: tListings('roomTag.laundry'),
    closet: tListings('roomTag.closet'),
    office: tListings('roomTag.office'),
  };
  const allFilterLabel = tListings('roomTag.allFilter');

  // Property type label from translations
  function propertyTypeLabel(type: string): string {
    const key = `propertyTypes.${type}` as 'propertyTypes.apartment';
    try {
      return t(key);
    } catch {
      return type;
    }
  }

  // Agent trust signals — rendered inside both the desktop aside and the
  // mobile agent card. Built once (fields + labels) so the two cards never
  // drift, and `showAgentTrust` guards the divider above it.
  const demoAgentCopy =
    listing.agentSlug === DEMO_AGENT_SLUG ? buildDemoAgentCopy(tDemo) : null;
  const agentBio = demoAgentCopy?.bio ?? listing.agentBio;
  const agentSpecialty = demoAgentCopy?.specialty ?? listing.agentSpecialty;
  const agentTrustFields: AgentTrustFields = {
    licenseNumber: listing.agentLicenseNumber,
    areasServed: listing.agentAreasServed,
    instagram: listing.agentInstagram,
    tiktok: listing.agentTiktok,
    businessHours: demoAgentCopy?.businessHours ?? listing.agentBusinessHours,
    timezone: listing.agentTimezone,
  };
  const agentTrustLabels = {
    licensePrefix: t('trust.licensePrefix'),
    areasTitle: t('trust.areasTitle'),
    hoursTitle: t('trust.hoursTitle'),
    followLabel: t('trust.followLabel'),
  };
  const showAgentTrust = hasAgentTrustSignals(agentTrustFields);

  // Stable, non-expiring public photo URLs for JSON-LD structured data so
  // Googlebot and AI crawlers never hit expired 1-hour presigned S3 URLs.
  const hostOrigin = publicOrigin();
  const stablePhotoUrls = rawPhotos.map(
    (p) => `${hostOrigin}${publicPhotoUrl(listing.id, p.id, p.r2Key, 1600)}`,
  );
  const agentProfileUrl = `${hostOrigin}/${locale}/u/${listing.agentSlug}`;
  const agentProfilePath = `/${locale}/u/${listing.agentSlug}`;
  const isSoldOrRented =
    listing.status === 'sold' || listing.status === 'rented';
  const isActiveListing = listing.status === 'active';
  const showOpenChatPrimary = isActiveListing && !waUrl;
  const showSeeAgentActiveCta =
    isSoldOrRented || (!isActiveListing && !waUrl);
  const hasMobileBar = Boolean(
    waUrl ||
      showOpenChatPrimary ||
      (listing.acceptsViewings && isActiveListing) ||
      showSeeAgentActiveCta,
  );

  return (
    <main className="bg-canvas text-neutral-100">
      {/* JSON-LD structured data — schema.org (parity with the /u listing route) */}
      <ListingJsonLd
        locale={locale}
        listing={{
          slug: listing.slug,
          addressPublicPart: listing.addressPublicPart,
          neighborhood: listing.neighborhood,
          propertyType: listing.propertyType,
          descriptionLong: listing.descriptionLong,
          priceCents: listing.priceCents,
          currency: listing.currency,
          beds: listing.beds,
          baths: listing.baths,
          m2: listing.m2,
          status: listing.status,
          operationType: listing.operationType,
          market: resolveMarket(listing.market, listing.agentMarket),
          areaUnit,
          lat: listing.lat,
          lng: listing.lng,
          amenities: listing.amenities,
          parkingSpots: listing.parkingSpots,
          floor: listing.floor,
          agentUrl: agentProfileUrl,
        }}
        agent={{
          displayName: listing.agentDisplayName,
          bio: agentBio,
          specialty: agentSpecialty,
          city: listing.agentCity,
          avatarUrlAbsolute: agentAvatarUrl,
          telephone: listing.agentWhatsappE164,
          organizationName: instance.companyName || brand,
        }}
        photoUrls={stablePhotoUrls.length > 0 ? stablePhotoUrls : photos.map((p) => p.url)}
        url={publicPageUrl}
      />
      {/* VideoObject JSON-LD — only when a ready video AND a first photo
          (reused as the required thumbnail) both exist. */}
      {video && (stablePhotoUrls[0] || photos[0]?.url) && (
        <VideoJsonLd
          video={{
            name: publicListingTitle(listing, locale),
            description: listing.descriptionLong ?? publicListingTitle(listing, locale),
            thumbnailUrl: stablePhotoUrls[0] ?? photos[0]!.url,
            uploadDate: video.createdAt.toISOString(),
            contentUrl: videoUrl ?? undefined,
            encodingFormat: 'video/mp4',
            embedUrl: video.publicSlug
              ? `${hostOrigin}/${locale}/v/${video.publicSlug}`
              : undefined,
          }}
        />
      )}
      <ViewTracker listingId={listing.id} />
      <BreadcrumbJsonLd
        items={[
          { name: listing.agentDisplayName, url: agentProfileUrl },
          { name: publicListingTitle(listing, locale), url: publicPageUrl },
        ]}
      />

      <div className="mx-auto max-w-[1100px] px-5 pt-6 md:px-10 md:pt-8">
        <Link
          href={agentProfilePath}
          data-testid="back-to-agent"
          className="mb-4 inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
        >
          <BackArrow />
          <span>{listing.agentDisplayName}</span>
        </Link>

        {/* ── Title (above the photos, Airbnb-style) ── */}
        <header className="pb-4">
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <h1 className="min-w-0 flex-1 font-display text-2xl font-semibold leading-tight tracking-tight text-neutral-50 md:text-4xl">
              {headline}
            </h1>
            <ShareListingWithBeacon
              listingId={listing.id}
              url={publicPageUrl}
              title={headline}
              labels={{ share: t('share'), copied: t('shareCopied') }}
            />
          </div>
          {locationLine && (
            <p className="mt-1.5 text-sm text-neutral-400">{locationLine}</p>
          )}
          {priceText && (
            <div
              data-testid="listing-header-price-mobile"
              className="mt-2.5 flex items-baseline gap-1.5 md:hidden"
            >
              <span className="font-display text-2xl font-semibold tabular-nums tracking-tight text-sand-200">
                {priceText}
              </span>
              {listing.operationType === 'rent' && (
                <span className="text-xs text-neutral-400">{t('perMonth')}</span>
              )}
            </div>
          )}
        </header>

        {/* ── Hero (contained, rounded — sits below the title so the page reads
            as scrollable from the first screen) ── */}
        <div className="relative">
          {(listing.status === 'sold' || listing.status === 'rented') && (
            <span className={`absolute right-3 top-3 z-20 text-amber-100 md:right-4 md:top-4 ${LISTING_MEDIA_BADGE}`}>
              {tListings(`status.${listing.status}`)}
            </span>
          )}
          {operationLabel && (
            <span className={`absolute left-3 top-3 z-20 text-sand-100 md:left-4 md:top-4 ${LISTING_MEDIA_BADGE}`}>
              {operationLabel}
            </span>
          )}
          {hasVideo ? (
            <VideoHero
              videoUrl={videoUrl}
              streamableUrl={video?.streamableUrl}
              listingId={listing.id}
              title={listingAddress}
              posterUrl={posterUrl}
              muteLabel={t('mute')}
              unmuteLabel={t('unmute')}
              playLabel={t('playVideo')}
              pauseLabel={t('pauseVideo')}
              aiBadgeLabel={isAiVideo ? tPublic('aiVideoBadge') : null}
            />
          ) : photos.length > 0 ? (
            // Photo-mosaic hero: 1 large + 2×2 thumbnails on desktop, single
            // tall photo on mobile. Every tile opens the full-screen lightbox.
            <PhotoHero
              photos={photos}
              altText={listingAddress}
              titleFallback={listingAddress}
              viewAllLabel={t('viewAllPhotos', { count: photos.length })}
              closeLabel={tPublic('galleryClose')}
              prevLabel={tPublic('galleryPrev')}
              nextLabel={tPublic('galleryNext')}
            />
          ) : (
            <div className="flex h-[44vh] max-h-[400px] min-h-[280px] w-full items-center justify-center rounded-2xl border border-white/[0.08] bg-surface">
              <span className="font-display text-base font-medium text-neutral-400">
                {brand}
              </span>
            </div>
          )}
        </div>

        {/* ── Stats strip ── */}
        <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-2 border-y border-white/[0.08] px-1 py-5">
          {listing.propertyType && (
            <StatChip value={propertyTypeLabel(listing.propertyType)} />
          )}
          {listing.beds != null && (
            <StatChip icon={<Bed size={17} />} value={String(listing.beds)} label={t('beds')} />
          )}
          {listing.baths != null && (
            <StatChip icon={<Bathtub size={17} />} value={String(listing.baths)} label={t('baths')} />
          )}
          {listing.m2 != null && (
            <StatChip
              icon={<Ruler size={17} />}
              value={formatAreaUnit(listing.m2, areaUnit, locale)}
              label={
                listing.m2Covered
                  ? t('coveredArea', {
                      value: formatAreaUnit(listing.m2Covered, areaUnit, locale),
                    })
                  : undefined
              }
            />
          )}
          {listing.parkingSpots != null && listing.parkingSpots > 0 && (
            <StatChip icon={<Car size={17} />} value={String(listing.parkingSpots)} label={t('parking')} />
          )}
          {/* pricePerAreaText is null for non-sale ops (the shared helper's
              guard), so this also renders only for sales. */}
          {pricePerAreaText && (
            <StatChip
              value={pricePerAreaText}
              label={t('pricePerArea', { unit: areaSymbol })}
            />
          )}
        </div>
        {listing.fees && listing.fees.length > 0 && listing.fees.map((f) => (
          <div key={f.key} className="px-1 py-2 text-sm tabular-nums text-neutral-400">
            {tListings(`fees.${f.key}` as 'fees.expensas')} {tListings(f.cadence === 'annual' ? 'perYear' : 'perMonth')}:{' '}
            <span className="font-mono text-neutral-200">{formatPrice(f.amountCents, f.currency, locale)}</span>
          </div>
        ))}

        {/* ── Main content grid: content left, agent sidebar right ── */}
        <div className="mt-8 grid grid-cols-1 gap-10 md:grid-cols-[1fr_320px] md:gap-12">
          {/* Left column */}
          <div className="min-w-0">
            {/* Description */}
            {(listing.disposition || listing.descriptionLong) && (
              <section className="mb-10">
                {listing.disposition && (
                  <h2 className={LISTING_EYEBROW}>
                    {listing.disposition}
                  </h2>
                )}
                {listing.descriptionLong && (
                  <p className="mt-3 max-w-[60ch] whitespace-pre-line text-base leading-relaxed text-neutral-200">
                    {listing.descriptionLong}
                  </p>
                )}
              </section>
            )}

            {/* Amenity tags */}
            {listing.amenities && listing.amenities.length > 0 && (
              <section className="mb-10">
                <h2 className={`mb-3 ${LISTING_EYEBROW}`}>
                  {t('amenities')}
                </h2>
                <div className="flex flex-wrap gap-2">
                  {amenityLabels(listing.amenities, locale).map((a) => (
                    <span
                      key={a}
                      className="rounded-md border border-white/[0.08] bg-surface-elevated px-3 py-1.5 text-sm text-neutral-200"
                    >
                      {a}
                    </span>
                  ))}
                </div>
              </section>
            )}

            {/* Property details */}
            {(listing.floor || listing.age || listing.orientation) && (
              <section className="mb-10">
                <h2 className={`mb-3 ${LISTING_EYEBROW}`}>
                  {t('details')}
                </h2>
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                  {listing.floor && (
                    <DetailItem label={t('floor')} value={listing.floor} />
                  )}
                  {listing.age && (
                    <DetailItem label={t('age')} value={listing.age} />
                  )}
                  {listing.orientation && (
                    <DetailItem label={t('orientation')} value={listing.orientation} />
                  )}
                </div>
              </section>
            )}

            {/* Photo gallery — only when the hero is a video. Without a video
                the PhotoHero mosaic already showcases the photos and opens the
                lightbox, so a second grid here would just duplicate them. */}
            {hasVideo && photos.length > 0 && (
              <section className="mb-10">
                <h2 className={`mb-3 ${LISTING_EYEBROW}`}>
                  {t('photos')}
                </h2>
                <PhotoGallery photos={photos} titleFallback={listingAddress} roomTagLabels={roomTagLabels} allFilterLabel={allFilterLabel} closeLabel={tPublic('galleryClose')} prevLabel={tPublic('galleryPrev')} nextLabel={tPublic('galleryNext')} />
              </section>
            )}

            {/* Location */}
            {(listing.neighborhood || (listing.lat != null && listing.lng != null)) && (
              <section className="mb-10">
                <h2 className={`mb-3 ${LISTING_EYEBROW}`}>
                  {t('location')}
                </h2>
                {listing.neighborhood && (
                  <p className="mb-4 text-base text-neutral-200">
                    {listing.neighborhood}
                    {listing.agentCity ? `, ${listing.agentCity}` : ''}
                  </p>
                )}
                {listing.lat != null && listing.lng != null && (
                  <MapBlock
                    lat={listing.lat}
                    lng={listing.lng}
                    title={t('mapTitle')}
                    directionsLabel={t('getDirections')}
                  />
                )}
              </section>
            )}

            {/* Mortgage calculator — sale + hard-currency only (US-style defaults). */}
            {listing.operationType === 'sale' &&
              listing.priceCents != null &&
              listing.priceCents > 0 &&
              supportsMortgageEstimate(listing.currency) && (
                <section className="mb-10">
                  <h2 className={`mb-3 ${LISTING_EYEBROW}`}>
                    {t('mortgageTitle')}
                  </h2>
                  <MortgageCalculator
                    priceCents={listing.priceCents}
                    currency={listing.currency ?? 'USD'}
                    locale={locale}
                    labels={{
                      downPayment: t('mortgageDownPayment'),
                      interestRate: t('mortgageInterestRate'),
                      termYears: t('mortgageTermYears'),
                      monthlyPayment: t('mortgageMonthly'),
                      totalInterest: t('mortgageTotalInterest'),
                      loanAmount: t('mortgageLoanAmount'),
                      years: t('mortgageYears'),
                    }}
                  />
                </section>
              )}
          </div>

          {/* Right column — booking-style card (sticky on desktop): price →
              CTA → agent, mirroring Airbnb's reservation card. */}
          <aside className="hidden md:block">
            <div className={`${LISTING_CARD} sticky top-8`}>
              {priceText && (
                <div className="mb-5">
                  <span className="font-display text-3xl font-semibold tabular-nums tracking-tight text-sand-200">
                    {priceText}
                  </span>
                  {listing.operationType === 'rent' && (
                    <span className="ml-1.5 text-sm text-neutral-400">{t('perMonth')}</span>
                  )}
                </div>
              )}

              {isSoldOrRented ? (
                <Link
                  href={agentProfilePath}
                  data-testid="sold-see-agent-cta"
                  className="inline-flex min-h-11 w-full items-center justify-center rounded-full bg-sand-200 px-4 text-center text-sm font-semibold text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 sm:text-base"
                >
                  {tPublic('seeAgentActiveListings', {
                    agent: listing.agentDisplayName,
                  })}
                </Link>
              ) : (
                <>
                  {waUrl ? (
                    <TrackedWhatsAppLink
                      href={waUrl}
                      listingId={listing.id}
                      className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-full bg-[#15803d] px-4 text-sm font-semibold text-white transition-colors duration-150 ease-out hover:bg-[#166534] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 sm:text-base"
                    >
                      <WhatsAppGlyph />
                      {t('sendMessage')}
                    </TrackedWhatsAppLink>
                  ) : isActiveListing ? (
                    <OpenChatCtaButton
                      listingId={listing.id}
                      label={t('chat.bubble')}
                      data-testid="sidebar-open-chat-cta"
                      className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-full bg-sand-200 px-4 text-sm font-semibold text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 sm:text-base"
                    />
                  ) : (
                    <Link
                      href={agentProfilePath}
                      className="inline-flex min-h-11 w-full items-center justify-center rounded-full bg-sand-200 px-4 text-center text-sm font-semibold text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 sm:text-base"
                    >
                      {tPublic('seeAgentActiveListings', {
                        agent: listing.agentDisplayName,
                      })}
                    </Link>
                  )}

                  {/* Book a viewing CTA — only when the agent has enabled viewing scheduling */}
                  {listing.acceptsViewings && isActiveListing && (
                    <Link
                      href={`/${locale}/p/${slug}/book`}
                      className="mt-2.5 inline-flex min-h-11 w-full items-center justify-center rounded-full border border-white/[0.14] bg-surface-elevated px-4 text-sm font-semibold text-neutral-100 transition-colors duration-150 ease-out hover:border-white/[0.22] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 sm:text-base"
                    >
                      {tBooking('bookViewing')}
                    </Link>
                  )}

                  {telegramUrl && isActiveListing && (
                    <a
                      href={telegramUrl}
                      target="_blank"
                      rel="noopener"
                      data-testid="sidebar-telegram-cta"
                      className="mt-2.5 inline-flex min-h-11 w-full items-center justify-center rounded-full border border-white/[0.14] bg-surface-elevated px-4 text-sm font-semibold text-neutral-100 transition-colors duration-150 ease-out hover:border-white/[0.22] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 sm:text-base"
                    >
                      {tPublic('telegramCta.label')}
                    </a>
                  )}
                </>
              )}

              <div className="mt-6 border-t border-white/[0.06] pt-6">
                <Link
                  href={agentProfilePath}
                  className="group flex items-center gap-4 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
                >
                  <AgentAvatar
                    name={listing.agentDisplayName}
                    src={agentAvatarUrl}
                    className="h-14 w-14 bg-surface-elevated text-lg font-semibold text-sand-200 ring-1 ring-white/10"
                  />
                  <div className="min-w-0">
                    <div className="text-base font-semibold text-neutral-50 underline-offset-4 group-hover:underline">
                      {listing.agentDisplayName}
                    </div>
                    {agentSpecialty && (
                      <div className="mt-0.5 text-sm text-neutral-400">
                        {agentSpecialty}
                      </div>
                    )}
                  </div>
                </Link>
                {agentBio && (
                  <p className="mt-4 text-sm leading-relaxed text-neutral-300">
                    {agentBio}
                  </p>
                )}
                {showAgentTrust && (
                  <div className="mt-5 border-t border-white/[0.06] pt-5">
                    <AgentTrustSignals
                      align="start"
                      fields={agentTrustFields}
                      labels={agentTrustLabels}
                    />
                  </div>
                )}
              </div>
            </div>
          </aside>
        </div>

        {/* ── Mobile agent card (visible on mobile only) ── */}
        <div className="mt-10 md:hidden">
          <div className={LISTING_CARD}>
            <Link
              href={agentProfilePath}
              className="group flex items-center gap-3 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
            >
              <AgentAvatar
                name={listing.agentDisplayName}
                src={agentAvatarUrl}
                className="h-12 w-12 bg-surface-elevated text-base font-semibold text-sand-200 ring-1 ring-white/10"
              />
              <div className="min-w-0">
                <div className="text-base font-semibold text-neutral-50 underline-offset-4 group-hover:underline">
                  {listing.agentDisplayName}
                </div>
                {agentSpecialty && (
                  <div className="mt-0.5 text-xs text-neutral-400">
                    {agentSpecialty}
                  </div>
                )}
              </div>
            </Link>
            {agentBio && (
              <p className="mt-3 text-sm leading-relaxed text-neutral-300">
                {agentBio}
              </p>
            )}
            {telegramUrl && isActiveListing && (
              <a
                href={telegramUrl}
                target="_blank"
                rel="noopener"
                className="mt-4 inline-flex min-h-11 w-full items-center justify-center rounded-full border border-white/[0.14] bg-surface-elevated px-4 text-sm font-semibold text-neutral-100 transition-colors duration-150 ease-out hover:border-white/[0.22] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
              >
                {tPublic('telegramCta.label')}
              </a>
            )}
            {showAgentTrust && (
              <div className="mt-4 border-t border-white/[0.06] pt-4">
                <AgentTrustSignals
                  align="start"
                  fields={agentTrustFields}
                  labels={agentTrustLabels}
                />
              </div>
            )}
          </div>
        </div>

        {/* ── More properties from this agent ── */}
        {otherListings.length > 0 && (
          <section className="mt-12 border-t border-white/[0.08] pt-8" data-testid="more-from-agent">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h2 className="font-display text-xl font-semibold tracking-tight text-neutral-50">
                {tPublic('moreFromAgent', { agent: listing.agentDisplayName })}
              </h2>
              <Link
                href={agentProfilePath}
                className="text-sm font-medium text-sand-200 underline-offset-4 hover:text-sand-100 hover:underline"
              >
                {tPublic('seeAgentActiveListings', {
                  agent: listing.agentDisplayName,
                })}
              </Link>
            </div>
            <ul className="mt-5 grid grid-cols-1 gap-5 sm:grid-cols-2 md:grid-cols-3">
              {otherListings.map((other) => {
                const otherHref = other.publicSlug
                  ? `/${locale}/p/${other.publicSlug}`
                  : `/${locale}/u/${listing.agentSlug}/listings/${other.slug}`;
                const facts = [
                  other.beds !== null ? `${other.beds} ${t('beds')}` : null,
                  other.baths !== null ? `${other.baths} ${t('baths')}` : null,
                  other.m2 !== null
                    ? formatAreaUnit(other.m2, other.areaUnit, locale)
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <li key={other.id}>
                    <Link
                      href={otherHref}
                      className="group flex h-full flex-col overflow-hidden rounded-2xl border border-white/[0.08] bg-surface transition-colors duration-150 ease-out hover:border-white/[0.16] hover:bg-surface-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
                    >
                      <div className="h-44 w-full overflow-hidden bg-surface-elevated">
                        {other.thumbUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={other.thumbUrl}
                            srcSet={other.thumbSrcSet}
                            sizes="(min-width: 768px) 320px, 100vw"
                            alt={other.title}
                            className="h-full w-full object-cover"
                            loading="lazy"
                            decoding="async"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-xs font-medium text-neutral-500">
                            {brand}
                          </div>
                        )}
                      </div>
                      <div className="flex flex-1 flex-col p-4">
                        <div className="font-display text-base font-medium leading-snug text-neutral-50">
                          {other.title}
                        </div>
                        {facts && (
                          <div className="mt-1.5 font-mono text-xs tabular-nums text-neutral-400">
                            {facts}
                          </div>
                        )}
                        {other.priceCents !== null && (
                          <div className="mt-auto pt-3 font-display text-lg font-semibold tabular-nums text-sand-200">
                            {formatPrice(other.priceCents, other.currency, locale, other.operationType)}
                          </div>
                        )}
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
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
          disclosure={
            (listing.agentWebChatAiEnabled ?? true) && instance.capabilities.ai
              ? tPublic('disclosure', { agent: listing.agentDisplayName, brand })
              : undefined
          }
          className="pb-32 md:pb-8"
          legal={publicFooterLegal(locale, {
            terms: tPublic('footer.terms'),
            privacy: tPublic('footer.privacy'),
          })}
        />
      </div>

      {/* ── Sticky mobile bottom bar: price + primary CTA (Airbnb-style) ── */}
      {hasMobileBar && (
        <div
          data-cookie-consent-avoid-bottom="true"
          data-testid="listing-mobile-cta"
          className="fixed inset-x-0 bottom-0 z-40 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-white/[0.08] bg-canvas/95 px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] backdrop-blur-md md:hidden"
        >
          {priceText && (
            <div className="min-w-0 max-w-full">
              <div className="truncate font-display text-base font-semibold tabular-nums tracking-tight text-sand-200">
                {priceText}
              </div>
              {listing.operationType === 'rent' && (
                <div className="text-xs text-neutral-400">{t('perMonth')}</div>
              )}
            </div>
          )}
          {/* On a narrow phone the buttons take a line of their own. */}
          <div className="flex min-w-0 flex-1 basis-60 items-stretch gap-2">
          {showSeeAgentActiveCta ? (
            <Link
              href={agentProfilePath}
              data-testid="mobile-sold-see-agent-cta"
              className="inline-flex min-h-11 min-w-0 flex-1 items-center justify-center rounded-full bg-sand-200 px-3 py-1.5 text-center leading-tight text-sm font-semibold text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
            >
              {tPublic('seeAgentActiveListings', {
                agent: listing.agentDisplayName,
              })}
            </Link>
          ) : (
            <>
              {waUrl ? (
                <TrackedWhatsAppLink
                  href={waUrl}
                  listingId={listing.id}
                  className="inline-flex min-h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-full bg-[#15803d] px-3 py-1.5 text-center leading-tight text-sm font-semibold text-white transition-colors duration-150 ease-out hover:bg-[#166534] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
                >
                  <WhatsAppGlyph />
                  {t('sendMessage')}
                </TrackedWhatsAppLink>
              ) : isActiveListing ? (
                <OpenChatCtaButton
                  listingId={listing.id}
                  label={t('chat.bubble')}
                  data-testid="mobile-open-chat-cta"
                  className="inline-flex min-h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-full bg-sand-200 px-3 py-1.5 text-center leading-tight text-sm font-semibold text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
                />
              ) : null}
              {listing.acceptsViewings && isActiveListing ? (
                <Link
                  href={`/${locale}/p/${slug}/book`}
                  className="inline-flex min-h-11 min-w-0 flex-1 items-center justify-center rounded-full border border-white/[0.14] bg-surface-elevated px-3 py-1.5 text-center leading-tight text-sm font-semibold text-neutral-100 transition-colors duration-150 ease-out hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
                >
                  {tBooking('bookViewing')}
                </Link>
              ) : telegramUrl && isActiveListing ? (
                <a
                  href={telegramUrl}
                  target="_blank"
                  rel="noopener"
                  className="inline-flex min-h-11 min-w-0 flex-1 items-center justify-center rounded-full border border-white/[0.14] bg-surface-elevated px-3 py-1.5 text-center leading-tight text-sm font-semibold text-neutral-100 transition-colors duration-150 ease-out hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
                >
                  {tPublic('telegramCta.label')}
                </a>
              ) : null}
            </>
          )}
          </div>
        </div>
      )}
      {/* VIS-01: hide chat when listing is not active (sold/rented still visible
          for archive pages, but listing-chat API requires status=active). */}
      {listing.status === 'active' && (
        <ListingChat
          listingId={listing.id}
          listingSlug={slug}
          agentName={listing.agentDisplayName}
          waUrl={waUrl}
          turnstileSiteKey={null}
          turnstileLang={turnstileLang(locale)}
          locale={locale}
          avoidMobileBottomBar={hasMobileBar}
          labels={{
            bubble: t('chat.bubble'),
            close: t('chat.close'),
            greeting: (listing.agentWebChatAiEnabled ?? true) && instance.capabilities.ai
              ? t('chat.greeting', { agent: listing.agentDisplayName })
              : t('chat.greetingAiOff', { agent: listing.agentDisplayName }),
            placeholder: t('chat.placeholder'),
            send: t('chat.send'),
            verifying: t('chat.verifying'),
            verificationFailed: t('chat.verificationFailed'),
            verificationRetry: t('chat.verificationRetry'),
            captureTitle: t('chat.captureTitle'),
            captureTitleNoWa: t('chat.captureTitleNoWa'),
            captureBody: t('chat.captureBody', { agent: listing.agentDisplayName }),
            continueWa: t('chat.continueWa'),
            error: t('chat.error'),
            typing: t('chat.typing'),
            captureNamePlaceholder: t('chat.captureNamePlaceholder'),
            capturePhonePlaceholder: t('chat.capturePhonePlaceholder'),
            capturePhonePlaceholderNoWa: t('chat.capturePhonePlaceholderNoWa'),
            captureSubmit: t('chat.captureSubmit'),
            captureSubmitNoWa: t('chat.captureSubmitNoWa'),
            captureInvalidPhone: t('chat.captureInvalidPhone'),
            captureKeepAsking: t('chat.captureKeepAsking'),
            aiEnhancedBadge: tPublic('aiEnhancedBadge'),
            remainingLabel: t('chat.remaining', { count: '{count}' }),
          }}
        />
      )}
    </main>
  );
}

// ───────────────────────────────────────────────────────────────────────────────
// Helpers
// ───────────────────────────────────────────────────────────────────────────────

function StatChip({
  value,
  label,
  icon,
}: {
  value: string;
  label?: string;
  icon?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-1.5">
      {icon && <span className="text-sand-200/75">{icon}</span>}
      <span className="font-mono text-base font-semibold tabular-nums text-neutral-100">
        {value}
      </span>
      {label && (
        <span className="text-xs font-medium text-neutral-400">
          {label}
        </span>
      )}
    </div>
  );
}

function DetailItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-l border-white/[0.08] pl-3">
      <div className={LISTING_EYEBROW}>
        {label}
      </div>
      <div className="mt-1 text-sm tabular-nums text-neutral-100">{value}</div>
    </div>
  );
}

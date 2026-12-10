import { notFound } from 'next/navigation';
import ReactDOM from 'react-dom';
import type { ReactNode } from 'react';
import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import {
  getListingByPublicSlug,
  getReadyVideoForListing,
  listPublicListingPhotos,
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
import { buildLocaleAlternates, publicHostName } from '@/lib/public-url';
import { buildPublicOpenGraph, PUBLIC_ROBOTS } from '@/lib/seo-og';
import { Bed, Bathtub, Car, Ruler } from '@phosphor-icons/react/dist/ssr';
import { ViewTracker } from './_view-tracker';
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
import { LISTING_EYEBROW } from '@/components/public/listing-chrome';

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
  const safeTitle = publicListingTitle(listing);
  const headline = publicListingHeadline({
    disposition: listing.disposition,
    neighborhood: listing.neighborhood,
    fallbackTitle: safeTitle,
  });
  const price = listing.priceCents
    ? formatPrice(listing.priceCents, listing.currency ?? 'USD', locale)
    : null;
  const title = price ? `${headline} · ${price}` : headline;
  const description = listing.descriptionLong?.slice(0, 150) ?? title;
  const baseAlternates = buildLocaleAlternates(locale, `/p/${slug}`);
  const origin = `https://${publicHostName()}`;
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

  const [video, rawPhotos] = await Promise.all([
    getReadyVideoForListing(listing.id),
    listPublicListingPhotos(listing.agentSlug, listing.slug),
  ]);

  // Full-size presigned URL stays for JSON-LD, the video poster and the
  // lightbox fallback; every rendered tile goes through the public photo
  // resizer (WebP, 480/960/1600) so the page stops shipping multi-MB JPEGs.
  const photos: GalleryPhoto[] = await Promise.all(
    rawPhotos.map(async (p) => ({
      id: p.id,
      url: await publicDownload(p.r2Key, 3600),
      thumbUrl: publicPhotoUrl(listing.id, p.id, p.r2Key, 480),
      srcSet: publicPhotoSrcSet(listing.id, p.id, p.r2Key),
      caption: p.caption,
      roomTag: p.roomTag,
      isAiEnhanced: p.isAiEnhanced,
    })),
  );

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
  const listingAddress = publicListingTitle(listing);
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
  const publicPageUrl = `https://${publicHostName()}/${locale}/p/${slug}`;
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
  const hostOrigin = `https://${publicHostName()}`;
  const stablePhotoUrls = rawPhotos.map(
    (p) => `${hostOrigin}${publicPhotoUrl(listing.id, p.id, p.r2Key, 1600)}`,
  );
  const agentProfileUrl = `${hostOrigin}/${locale}/u/${listing.agentSlug}`;

  return (
    <main className="bg-neutral-950 text-neutral-100">
      {/* JSON-LD structured data — schema.org (parity with the /u listing route) */}
      <ListingJsonLd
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
            name: publicListingTitle(listing),
            description: listing.descriptionLong ?? publicListingTitle(listing),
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
          { name: publicListingTitle(listing), url: publicPageUrl },
        ]}
      />

      <div className="mx-auto max-w-[1100px] px-5 pt-6 md:px-10 md:pt-8">
        {/* ── Title (above the photos, Airbnb-style) ── */}
        <header className="pb-4">
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
            <h1 className="min-w-0 flex-1 font-display text-[24px] font-semibold leading-[1.12] tracking-tighter text-neutral-50 md:text-[34px]">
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
            <p className="mt-1.5 text-[14px] text-neutral-400">{locationLine}</p>
          )}
        </header>

        {/* ── Hero (contained, rounded — sits below the title so the page reads
            as scrollable from the first screen) ── */}
        <div className="relative">
          {(listing.status === 'sold' || listing.status === 'rented') && (
            <span className="absolute right-3 top-3 z-20 rounded-full bg-neutral-950/80 px-3 py-1.5 text-[12px] font-semibold uppercase tracking-[0.08em] text-amber-100 ring-1 ring-white/15 backdrop-blur-md md:right-4 md:top-4">
              {tListings(`status.${listing.status}`)}
            </span>
          )}
          {operationLabel && (
            <span className="absolute left-3 top-3 z-20 rounded-full bg-neutral-950/75 px-3 py-1.5 text-[12px] font-semibold uppercase tracking-[0.08em] text-sand-100 ring-1 ring-white/15 backdrop-blur-md md:left-4 md:top-4">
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
              aiBadgeLabel={tPublic('aiVideoBadge')}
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
            <div className="flex h-[44vh] max-h-[400px] min-h-[280px] w-full items-center justify-center rounded-[20px] bg-neutral-900">
              <span className="font-display text-[14px] font-medium uppercase tracking-[0.18em] text-neutral-500">
                {brand.toUpperCase()}
              </span>
            </div>
          )}
        </div>

        {/* ── Stats strip ── */}
        <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-2 border-y border-white/[0.06] px-1 py-5">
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
              rawLabel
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
              rawLabel
            />
          )}
        </div>
        {listing.fees && listing.fees.length > 0 && listing.fees.map((f) => (
          <div key={f.key} className="px-1 py-2 text-[13px] text-neutral-400">
            {tListings(`fees.${f.key}` as 'fees.expensas')} {tListings(f.cadence === 'annual' ? 'perYear' : 'perMonth')}: {formatPrice(f.amountCents, f.currency, locale)}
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
                  <p className="mt-3 max-w-[60ch] text-balance text-[15px] leading-relaxed text-neutral-200">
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
                  {listing.amenities.map((a) => (
                    <span
                      key={a}
                      className="rounded-full border border-white/10 bg-white/[0.03] px-3 py-1 text-[13px] text-neutral-300"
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
                  <p className="mb-4 text-[15px] text-neutral-200">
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
            <div className="bg-surface glass-edge sticky top-8 rounded-[24px] p-7">
              {priceText && (
                <div className="mb-5">
                  <span className="font-display text-[28px] font-semibold tracking-tight text-sand-200">
                    {priceText}
                  </span>
                  {listing.operationType === 'rent' && (
                    <span className="ml-1 text-[13px] text-neutral-400">{t('perMonth')}</span>
                  )}
                </div>
              )}

              {waUrl && (
                <a
                  href={waUrl}
                  target="_blank"
                  rel="noopener"
                  className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-full bg-[#15803d] px-4 text-[15px] font-semibold text-white transition hover:bg-[#166534] active:scale-[0.98]"
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" />
                  </svg>
                  {t('sendMessage')}
                </a>
              )}

              {/* Book a viewing CTA — only when the agent has enabled viewing scheduling */}
              {listing.acceptsViewings && listing.status === 'active' && (
                <a
                  href={`/${locale}/p/${slug}/book`}
                  className="mt-2 inline-flex min-h-11 w-full items-center justify-center rounded-full border border-white/20 bg-white/[0.05] px-4 text-[15px] font-semibold text-neutral-100 transition hover:bg-white/[0.10] active:scale-[0.98]"
                >
                  {tBooking('bookViewing')}
                </a>
              )}

              <div className={priceText || waUrl || listing.acceptsViewings ? 'mt-6 border-t border-white/[0.06] pt-6' : ''}>
                <div className="flex items-center gap-4">
                  <AgentAvatar
                    name={listing.agentDisplayName}
                    src={agentAvatarUrl}
                    className="h-14 w-14 bg-white/[0.06] text-[18px] font-semibold text-sand-200"
                  />
                  <div className="min-w-0">
                    <div className="text-[16px] font-semibold text-neutral-50">
                      {listing.agentDisplayName}
                    </div>
                    {agentSpecialty && (
                      <div className="mt-0.5 text-[13px] text-neutral-400">
                        {agentSpecialty}
                      </div>
                    )}
                  </div>
                </div>
                {agentBio && (
                  <p className="mt-4 text-[13px] leading-relaxed text-neutral-300">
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
          <div className="bg-surface glass-edge rounded-[24px] p-6">
            <div className="flex items-center gap-3">
              {agentAvatarUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={agentAvatarUrl}
                  alt={listing.agentDisplayName}
                  className="h-12 w-12 rounded-full object-cover"
                />
              ) : (
                <div className="grid h-12 w-12 place-items-center rounded-full bg-white/[0.06] text-[16px] font-semibold text-sand-200">
                  {listing.agentDisplayName.charAt(0).toUpperCase()}
                </div>
              )}
              <div className="min-w-0">
                <div className="text-[15px] font-semibold text-neutral-50">
                  {listing.agentDisplayName}
                </div>
                {agentSpecialty && (
                  <div className="mt-0.5 text-[12px] text-neutral-400">
                    {agentSpecialty}
                  </div>
                )}
              </div>
            </div>
            {agentBio && (
              <p className="mt-3 text-[13px] leading-relaxed text-neutral-300">
                {agentBio}
              </p>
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
          disclosure={tPublic('disclosure', {
            agent: listing.agentDisplayName,
            brand,
          })}
          className="pb-32 md:pb-8"
          legal={publicFooterLegal(locale, {
            terms: tPublic('footer.terms'),
            privacy: tPublic('footer.privacy'),
          })}
        />
      </div>

      {/* ── Sticky mobile bottom bar: price + WhatsApp CTA (Airbnb-style) ── */}
      {(waUrl || listing.acceptsViewings) && (
        <div
          data-cookie-consent-avoid-bottom="true"
          data-testid="listing-mobile-cta"
          className="fixed inset-x-0 bottom-0 z-40 flex items-center gap-3 border-t border-white/[0.06] bg-neutral-950/95 px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] backdrop-blur-md md:hidden"
        >
          {priceText && (
            <div className="min-w-0 shrink">
              <div className="truncate font-display text-[16px] font-semibold tracking-tight text-sand-200">
                {priceText}
              </div>
              {listing.operationType === 'rent' && (
                <div className="text-[11px] text-neutral-400">{t('perMonth')}</div>
              )}
            </div>
          )}
          {waUrl && (
            <a
              href={waUrl}
              target="_blank"
              rel="noopener"
              className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-full bg-[#15803d] px-4 text-[15px] font-semibold text-white transition hover:bg-[#166534] active:scale-[0.98]"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" />
              </svg>
              {t('sendMessage')}
            </a>
          )}
          {listing.acceptsViewings && listing.status === 'active' && (
            <a
              href={`/${locale}/p/${slug}/book`}
              className="inline-flex min-h-11 flex-1 items-center justify-center rounded-full border border-white/20 bg-white/[0.05] px-4 text-[15px] font-semibold text-neutral-100 transition hover:bg-white/[0.10] active:scale-[0.98]"
            >
              {tBooking('bookViewing')}
            </a>
          )}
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
          avoidMobileBottomBar={!!(waUrl || listing.acceptsViewings)}
          labels={{
            bubble: t('chat.bubble'),
            close: t('chat.close'),
            greeting: (listing.agentWebChatAiEnabled ?? true)
              ? t('chat.greeting', { agent: listing.agentDisplayName })
              : t('chat.greetingAiOff', { agent: listing.agentDisplayName }),
            placeholder: t('chat.placeholder'),
            send: t('chat.send'),
            verifying: t('chat.verifying'),
            verificationFailed: t('chat.verificationFailed'),
            verificationRetry: t('chat.verificationRetry'),
            captureTitle: t('chat.captureTitle'),
            captureBody: t('chat.captureBody', { agent: listing.agentDisplayName }),
            continueWa: t('chat.continueWa'),
            error: t('chat.error'),
            typing: t('chat.typing'),
            captureNamePlaceholder: t('chat.captureNamePlaceholder'),
            capturePhonePlaceholder: t('chat.capturePhonePlaceholder'),
            captureSubmit: t('chat.captureSubmit'),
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
  rawLabel = false,
}: {
  value: string;
  label?: string;
  icon?: ReactNode;
  // When the label carries a unit (e.g. "/ 51 m²", "/m²"), skip the
  // uppercase transform — it corrupts the SI symbol "m²" into "M²".
  // Word labels (BEDS, BATHS) keep the tracked small-caps aesthetic.
  rawLabel?: boolean;
}) {
  return (
    <div className="flex items-center gap-1.5">
      {icon && <span className="text-sand-200/70">{icon}</span>}
      <span className="text-[16px] font-semibold text-neutral-100">
        {value}
      </span>
      {label && (
        <span
          className={`text-[10.5px] font-medium tracking-[0.08em] text-neutral-400${
            rawLabel ? '' : ' uppercase'
          }`}
        >
          {label}
        </span>
      )}
    </div>
  );
}

function DetailItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-l border-white/10 pl-3">
      <div className={`${LISTING_EYEBROW}`}>
        {label}
      </div>
      <div className="mt-1 text-[14px] text-neutral-100">{value}</div>
    </div>
  );
}

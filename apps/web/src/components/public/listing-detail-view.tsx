import Link from 'next/link';
import { amenityLabels } from '@reeltor/i18n';
import ReactDOM from 'react-dom';
import { BackArrow } from '@/components/public/back-arrow';
import {
  publicListingTitle,
  type ListingStatus,
} from '@reeltor/listings';
import { formatPrice } from '@/lib/format-price';
import { formatAreaUnit, M2_TO_SQFT } from '@/lib/format-area';
import { publicOrigin } from '@/lib/public-url';
import { StatusBadge } from '@/app/[locale]/_components/status-badge';
import { HERO_SIZES, ListingGallery } from '@/app/[locale]/u/[slug]/listings/[listingSlug]/_gallery';
import { ListingJsonLd } from '@/app/[locale]/u/[slug]/listings/[listingSlug]/_jsonld';
import { VideoJsonLd } from '@/app/[locale]/u/[slug]/listings/[listingSlug]/_video-jsonld';
import { BreadcrumbJsonLd } from '@/app/[locale]/u/[slug]/listings/[listingSlug]/_breadcrumb-jsonld';
import { ViewTracker } from '@/app/[locale]/u/[slug]/listings/[listingSlug]/_view-tracker';
import { ListingChat } from '@/components/public/listing-chat';
import { MapBlock } from '@/components/public/map-block';
import { MortgageCalculator } from '@/components/public/mortgage-calculator';
import { DemoCta, type DemoCtaConfig } from '@/components/public/demo-cta';
import { PublicFooter, publicFooterLegal } from '@/components/public/public-footer';
import type { ListingDetailPageData } from '@/lib/public-page-loaders';
import { AgentAvatar } from '@/components/public/agent-avatar';
import { ShareListingButton } from '@/components/public/share-listing-button';
import { ShareListingWithBeacon } from '@/app/[locale]/p/[slug]/_event-beacons';
import {
  OpenChatCtaButton,
  TrackedWhatsAppLink,
} from '@/components/public/tracked-cta';
import {
  AgentTrustSignals,
  hasAgentTrustSignals,
  type AgentTrustFields,
} from '@/components/public/agent-trust-signals';
import { WhatsAppGlyph } from '@/components/public/whatsapp-glyph';
import type { DemoAgentCopy } from '@/lib/demo-agent-copy';
import { supportsMortgageEstimate } from '@/lib/mortgage-estimate';
import {
  LISTING_CARD,
  LISTING_EYEBROW as EYEBROW,
  LISTING_MEDIA_BADGE as MEDIA_BADGE,
} from '@/components/public/listing-chrome';

export function ListingDetailView({
  data,
  locale,
  slug,
  listingSlug,
  t,
  env,
  demo,
  demoAgentCopy,
  bookingCta,
  brand = 'Realtor',
  aiConfigured = false,
}: {
  data: ListingDetailPageData;
  locale: string;
  slug: string;
  listingSlug: string;
  t: {
    // Value-bag type mirrors next-intl's Translator signature so the route can
    // pass the getTranslations() results straight through without a cast.
    listings: (k: string, v?: Record<string, string | number | Date>) => string;
    public: (k: string, v?: Record<string, string | number | Date>) => string;
    publicListing: (k: string, v?: Record<string, string | number | Date>) => string;
  };
  env: { turnstileSiteKey: string | null; turnstileLang: string };
  demo?: DemoCtaConfig;
  demoAgentCopy?: DemoAgentCopy;
  /** Gated "Book a viewing" CTA. Only the real /u route passes this (the agent
   *  enabled viewings and the listing has a /p publicSlug); the demo showcase
   *  passes nothing so its markup is unchanged. */
  bookingCta?: { href: string; label: string } | null;
  brand?: string;
  /** Whether a model is set up: without one the chat does not call itself an AI. */
  aiConfigured?: boolean;
}) {
  const tListings = t.listings;
  const tPublic = t.public;
  const tPublicListing = t.publicListing;
  const {
    agent,
    listing,
    photos,
    heroUrl,
    readyVideo,
    videoMasterUrl,
    avatarUrl,
    listingUrlAbsolute,
    waUrl,
    areaUnit,
    areaSymbol,
    isAiVideo = false,
    telegramUrl = null,
    otherActiveListings = [],
  } = data;

  // Preload the LCP image — the gallery hero (first photo). The gallery's
  // hero <img> also carries fetchPriority="high"; this kicks the fetch off
  // from the document <head> before the markup streams in.
  // The hero <img> carries a srcset, so the preload must advertise the same
  // candidates or the browser fetches the full-size object AND the variant.
  if (heroUrl) {
    ReactDOM.preload(heroUrl, {
      as: 'image',
      fetchPriority: 'high',
      imageSrcSet: photos[0]?.heroSrcSet,
      imageSizes: photos[0]?.heroSrcSet ? HERO_SIZES : undefined,
    });
  }

  const statusLabel = tListings(`status.${listing.status}` as 'status.active');
  const listingAddress = publicListingTitle(listing, locale);
  const keyFacts: string[] = [];
  if (listing.beds !== null) keyFacts.push(tPublicListing('factBeds', { count: listing.beds }));
  if (listing.baths !== null) keyFacts.push(tPublicListing('factBaths', { count: listing.baths }));
  if (listing.m2 !== null) keyFacts.push(formatAreaUnit(listing.m2, areaUnit, locale));
  if (listing.propertyType) {
    keyFacts.push(
      tPublicListing(`propertyTypes.${listing.propertyType}` as 'propertyTypes.apartment'),
    );
  }
  if (listing.parkingSpots !== null && listing.parkingSpots > 0) {
    keyFacts.push(tPublicListing('factParking', { count: listing.parkingSpots }));
  }
  const detailRows: { label: string; value: string }[] = [];
  if (listing.floor) detailRows.push({ label: tPublicListing('floor'), value: listing.floor });
  if (listing.age) detailRows.push({ label: tPublicListing('age'), value: listing.age });
  if (listing.orientation) {
    detailRows.push({ label: tPublicListing('orientation'), value: listing.orientation });
  }
  if (listing.m2Covered !== null) {
    detailRows.push({
      label: tPublicListing('coveredAreaLabel'),
      value: formatAreaUnit(listing.m2Covered, areaUnit, locale),
    });
  }
  const amenities = amenityLabels(listing.amenities, locale);
  const agentBio = demoAgentCopy?.bio ?? agent.bio;
  const agentSpecialty = demoAgentCopy?.specialty ?? agent.specialty;
  const agentProfilePath = demo ? demo.listingHrefBase : `/${locale}/u/${slug}`;
  const isSoldOrRented =
    !demo && (listing.status === 'sold' || listing.status === 'rented');
  const isActiveForChat = Boolean(demo || listing.status === 'active');
  const showOpenChatPrimary = !waUrl && isActiveForChat;
  const showSeeAgentActiveCta =
    isSoldOrRented || (!isActiveForChat && !waUrl);
  const mobileBar = Boolean(
    waUrl || bookingCta || showOpenChatPrimary || showSeeAgentActiveCta,
  );
  const agentTrustFields: AgentTrustFields = {
    licenseNumber: agent.licenseNumber ?? null,
    areasServed: agent.areasServed ?? [],
    instagram: agent.instagramHandle ?? null,
    tiktok: agent.tiktokHandle ?? null,
    businessHours: demoAgentCopy?.businessHours ?? agent.businessHours ?? null,
    timezone: agent.timezone ?? null,
  };
  const agentTrustLabels = {
    licensePrefix: tPublic('trust.licensePrefix'),
    areasTitle: tPublic('trust.areasTitle'),
    hoursTitle: tPublic('trust.hoursTitle'),
    followLabel: tPublic('trust.followLabel'),
  };
  const showAgentTrust = hasAgentTrustSignals(agentTrustFields);

  return (
    <>
      {/* DemoCta — full-width sticky bar rendered ABOVE main so it spans the
          viewport edge-to-edge; renders only in demo mode, so /u listing-detail
          stays byte-identical when demo is undefined (a falsy fragment child
          emits nothing). */}
      {demo && <DemoCta {...demo} />}
      <main
        className={`mx-auto max-w-[1100px] px-6 pt-16 lg:px-10 ${mobileBar ? 'pb-32 md:pb-16' : 'pb-16'}`}
      >
      {/* JSON-LD structured data — schema.org */}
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
          market: listing.market,
          areaUnit,
          lat: listing.lat,
          lng: listing.lng,
          amenities: listing.amenities,
          parkingSpots: listing.parkingSpots,
          floor: listing.floor,
          agentUrl: `${publicOrigin()}/${locale}/u/${slug}`,
        }}
        agent={{
          displayName: agent.displayName,
          bio: agentBio,
          specialty: agentSpecialty,
          city: agent.city,
          avatarUrlAbsolute: avatarUrl,
          organizationName: brand,
        }}
        photoUrls={photos.map((p) => {
          const largestSrc = p.heroSrcSet?.split(',').pop()?.trim().split(/\s+/)[0];
          const stable = largestSrc || p.thumbUrl || p.url;
          return stable.startsWith('/') ? `${publicOrigin()}${stable}` : stable;
        })}
        url={
          listing.publicSlug && !demo
            ? `${publicOrigin()}/${locale}/p/${listing.publicSlug}`
            : listingUrlAbsolute
        }
      />
      {/* VideoObject JSON-LD — only when a ready video AND a first photo
          (reused as the required thumbnail) both exist. */}
      {readyVideo && photos[0]?.url && (
        <VideoJsonLd
          video={{
            name: publicListingTitle(listing, locale),
            description: listing.descriptionLong ?? publicListingTitle(listing, locale),
            thumbnailUrl: (() => {
              const p = photos[0]!;
              const largestSrc = p.heroSrcSet?.split(',').pop()?.trim().split(/\s+/)[0];
              const first = largestSrc || p.thumbUrl || p.url;
              return first.startsWith('/') ? `${publicOrigin()}${first}` : first;
            })(),
            uploadDate: readyVideo.createdAt.toISOString(),
            contentUrl: videoMasterUrl ?? undefined,
            encodingFormat: 'video/mp4',
            embedUrl: readyVideo.publicSlug
              ? `${publicOrigin()}/${locale}/v/${readyVideo.publicSlug}`
              : undefined,
          }}
        />
      )}
      {/* Demo listings are isDemo and the track API 404s them — skip product
          analytics entirely. Prefer aggregate funnel events on marketing
          surfaces (trackAnon) rather than rejected listing beacons. Real /u
          pages pass the owner id so ViewTracker can skip after a client
          session probe (the RSC is ISR and does not call auth()). */}
      <ViewTracker
        listingId={listing.id}
        skip={Boolean(demo)}
        ownerUserId={demo ? undefined : agent.userId}
      />
      <BreadcrumbJsonLd
        items={[
          { name: agent.displayName, url: `${publicOrigin()}/${locale}/u/${slug}` },
          {
            name: publicListingTitle(listing, locale),
            url:
              listing.publicSlug && !demo
                ? `${publicOrigin()}/${locale}/p/${listing.publicSlug}`
                : listingUrlAbsolute,
          },
        ]}
      />
      {/* UX-7: bumped contrast (previous text-[10.5px] sand-200 was near
          invisible against the canvas) so the breadcrumb actually reads
          as a back link. */}
      <Link
        href={demo ? demo.listingHrefBase : `/${locale}/u/${slug}`}
        className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
      >
        <BackArrow />
        <span>{agent.displayName}</span>
      </Link>

      {/* VIS-2: on mobile the title used to wrap mid-name while the status
          pill floated to the right and crammed the price in 220px of vertical
          space. Stack title → price → status as a single column on mobile;
          float the pill to the right only on md+. */}
      <header className="mt-6 border-b border-white/[0.08] pb-10">
        <h1 className="break-words font-display text-3xl font-semibold leading-tight tracking-tight text-neutral-50 md:text-5xl">
          {publicListingTitle(listing, locale)}
        </h1>
        <div className="mt-5 flex flex-wrap items-baseline gap-4 md:mt-7 md:items-center md:justify-between md:gap-6">
          {listing.priceCents !== null && (
            <div className="font-display text-3xl font-semibold tabular-nums tracking-tight text-sand-200 md:text-4xl">
              {formatPrice(listing.priceCents, listing.currency, locale)}
              {listing.operationType === 'rent' && (
                <span className="ml-2 font-sans text-sm font-normal text-neutral-400">
                  {tPublicListing('perMonth')}
                </span>
              )}
            </div>
          )}
          <div className="flex items-center gap-3">
            <StatusBadge
              status={listing.status as ListingStatus}
              label={statusLabel}
              size="md"
            />
            {demo ? (
              <ShareListingButton
                url={listingUrlAbsolute}
                title={publicListingTitle(listing, locale)}
                labels={{
                  share: tPublicListing('share'),
                  copied: tPublicListing('shareCopied'),
                }}
              />
            ) : (
              <ShareListingWithBeacon
                listingId={listing.id}
                url={
                  listing.publicSlug
                    ? `${publicOrigin()}/${locale}/p/${listing.publicSlug}`
                    : listingUrlAbsolute
                }
                title={publicListingTitle(listing, locale)}
                labels={{
                  share: tPublicListing('share'),
                  copied: tPublicListing('shareCopied'),
                }}
              />
            )}
          </div>
        </div>
        {/* Key facts up front: buyers decide in the first screen whether a
            place fits, so beds / baths / size / type sit under the price
            instead of below the video and gallery. */}
        {keyFacts.length > 0 && (
          <ul className="mt-5 flex flex-wrap gap-2" data-testid="listing-key-facts">
            {keyFacts.map((fact) => (
              <li
                key={fact}
                className="rounded-md border border-white/[0.08] bg-surface-elevated px-3 py-1.5 font-mono text-xs font-medium tabular-nums text-neutral-100 sm:text-sm"
              >
                {fact}
              </li>
            ))}
          </ul>
        )}
      </header>

      {/* Video hero — above the photo gallery when a ready video exists */}
      {readyVideo && (
        <section className="mt-10">
          <h2 className={`mb-4 ${EYEBROW}`}>
            {tPublicListing('videoTourLabel')}
          </h2>
          {readyVideo.streamableUrl ? (
            <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-surface">
              <div className="relative aspect-video w-full">
                <iframe
                  src={readyVideo.streamableUrl}
                  title={tPublicListing('videoTourAlt')}
                  className="absolute inset-0 h-full w-full"
                  allowFullScreen
                  allow="autoplay; fullscreen"
                  loading="lazy"
                />
                {isAiVideo && (
                  <span className={`absolute bottom-4 left-4 ${MEDIA_BADGE}`}>
                    {tPublic('aiVideoBadge')}
                  </span>
                )}
              </div>
            </div>
          ) : videoMasterUrl ? (
            <div className="relative overflow-hidden rounded-2xl border border-white/[0.08] bg-surface">
              {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
              <video
                src={videoMasterUrl}
                controls
                playsInline
                preload="metadata"
                // First photo as poster so the player shows the listing instead
                // of a black box before the buyer presses play (this player has
                // controls and does not autoplay, unlike the /p and /v heroes).
                poster={photos[0]?.url ?? undefined}
                className="aspect-video w-full"
                aria-label={tPublicListing('videoTourAlt')}
              />
              {isAiVideo && (
                <span className={`absolute bottom-4 left-4 ${MEDIA_BADGE}`}>
                  {tPublic('aiVideoBadge')}
                </span>
              )}
            </div>
          ) : null}
        </section>
      )}

      <ListingGallery
        photos={photos}
        titleFallback={listingAddress}
        labels={{
          openLabel: tPublic('galleryOpen'),
          closeLabel: tPublic('galleryClose'),
          prevLabel: tPublic('galleryPrev'),
          nextLabel: tPublic('galleryNext'),
          roomTagLabels: {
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
          },
          allFilterLabel: tListings('roomTag.allFilter'),
        }}
      />

      <section className="mt-12 grid grid-cols-1 gap-12 md:grid-cols-[2fr_1fr] md:gap-16">
        <div>
          {listing.descriptionLong && (
            <p className="max-w-[60ch] whitespace-pre-line text-base leading-relaxed text-neutral-200">
              {listing.descriptionLong}
            </p>
          )}
          {/* Beds / baths / size / type already sit under the price as key
              facts; this grid keeps the derived numbers (price per area, fees). */}
          <dl className="mt-8 grid grid-cols-2 gap-4 md:grid-cols-3">
            {listing.operationType === 'sale' && listing.priceCents !== null && listing.priceCents > 0 && listing.m2 !== null && listing.m2 >= 10 && (
              <Stat
                label={tPublicListing('pricePerArea', { unit: areaSymbol })}
                value={formatPrice(
                  Math.round(
                    listing.priceCents /
                      (areaUnit === 'sqft' ? listing.m2 * M2_TO_SQFT : listing.m2),
                  ),
                  listing.currency,
                  locale,
                )}
              />
            )}
            {/* Market-aware fees */}
            {Array.isArray(listing.fees) && listing.fees.map((f: { key: string; amountCents: number; currency: string; cadence: string }) => (
              <Stat
                key={f.key}
                label={`${tListings(`fees.${f.key}` as 'fees.expensas')} ${tListings(f.cadence === 'annual' ? 'perYear' : 'perMonth')}`}
                value={formatPrice(f.amountCents, f.currency, locale)}
              />
            ))}
          </dl>

          {amenities.length > 0 && (
            <section className="mt-10">
              <h2 className={`mb-3 ${EYEBROW}`}>{tPublicListing('amenities')}</h2>
              <ul className="flex flex-wrap gap-2">
                {amenities.map((a) => (
                  <li
                    key={a}
                    className="rounded-md border border-white/[0.08] bg-surface-elevated px-3 py-1.5 text-sm text-neutral-200"
                  >
                    {a}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {detailRows.length > 0 && (
            <section className="mt-10">
              <h2 className={`mb-3 ${EYEBROW}`}>{tPublicListing('details')}</h2>
              <dl className="grid grid-cols-2 gap-4 md:grid-cols-3">
                {detailRows.map((row) => (
                  <div
                    key={row.label}
                    className="border-l border-white/[0.08] pl-3"
                  >
                    <dt className={EYEBROW}>
                      {row.label}
                    </dt>
                    <dd className="mt-1 text-sm font-medium tabular-nums text-neutral-100">{row.value}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}

          {listing.lat !== null && listing.lng !== null && (
            <section className="mt-10">
              <h2 className={`mb-3 ${EYEBROW}`}>
                {tPublicListing('mapTitle')}
              </h2>
              <MapBlock
                lat={listing.lat}
                lng={listing.lng}
                title={tPublicListing('mapTitle')}
                directionsLabel={tPublicListing('getDirections')}
              />
            </section>
          )}

          {listing.operationType === 'sale' &&
            listing.priceCents !== null &&
            listing.priceCents > 0 &&
            supportsMortgageEstimate(listing.currency) && (
              <section className="mt-10">
                <h2 className={`mb-3 ${EYEBROW}`}>
                  {tPublicListing('mortgageTitle')}
                </h2>
                <MortgageCalculator
                  priceCents={listing.priceCents}
                  currency={listing.currency ?? 'USD'}
                  locale={locale}
                  labels={{
                    downPayment: tPublicListing('mortgageDownPayment'),
                    interestRate: tPublicListing('mortgageInterestRate'),
                    termYears: tPublicListing('mortgageTermYears'),
                    monthlyPayment: tPublicListing('mortgageMonthly'),
                    totalInterest: tPublicListing('mortgageTotalInterest'),
                    loanAmount: tPublicListing('mortgageLoanAmount'),
                    years: tPublicListing('mortgageYears'),
                  }}
                />
              </section>
            )}
        </div>

        <aside className="hidden md:sticky md:top-24 md:block md:self-start">
          {/* Contact card: who the buyer is talking to, then the conversion actions.
              Sticky so it follows the description, map and mortgage sections. */}
          <div className={LISTING_CARD}>
            <Link
              href={agentProfilePath}
              className="group flex items-center gap-3 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
            >
              <AgentAvatar
                name={agent.displayName}
                src={avatarUrl}
                className="h-11 w-11 bg-surface-elevated font-display text-lg font-semibold text-sand-200 ring-1 ring-white/10"
              />
              <div className="min-w-0">
                <div className="truncate text-sm font-medium text-neutral-50 underline-offset-4 group-hover:underline">
                  {agent.displayName}
                </div>
                {(agentSpecialty || agent.city) && (
                  <div className="truncate text-xs text-neutral-400">
                    {[...new Set([agentSpecialty, agent.city])].filter(Boolean).join(' · ')}
                  </div>
                )}
              </div>
            </Link>
            {(waUrl || bookingCta || showOpenChatPrimary || showSeeAgentActiveCta || (telegramUrl && isActiveForChat)) && (
              <div className="mt-5 flex flex-col gap-2.5">
                {showSeeAgentActiveCta ? (
                  <Link
                    href={agentProfilePath}
                    data-testid="sold-see-agent-cta"
                    className="inline-flex min-h-11 w-full items-center justify-center rounded-full bg-sand-200 px-4 text-center text-sm font-medium text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
                  >
                    {tPublic('seeAgentActiveListings', { agent: agent.displayName })}
                  </Link>
                ) : (
                  <>
                    {waUrl ? (
                      <TrackedWhatsAppLink
                        href={waUrl}
                        listingId={listing.id}
                        demo={Boolean(demo)}
                        className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-full bg-[#15803d] px-4 text-sm font-medium text-white transition-colors duration-150 ease-out hover:bg-[#166534] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
                      >
                        <WhatsAppGlyph />
                        {tPublic('waCta.label')}
                      </TrackedWhatsAppLink>
                    ) : showOpenChatPrimary ? (
                      <OpenChatCtaButton
                        listingId={listing.id}
                        demo={Boolean(demo)}
                        label={tPublicListing('chat.bubble')}
                        data-testid="sidebar-open-chat-cta"
                        className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-full bg-sand-200 px-4 text-sm font-medium text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
                      />
                    ) : null}
                    {bookingCta && (
                      <a
                        href={bookingCta.href}
                        className="inline-flex min-h-11 w-full items-center justify-center rounded-full border border-white/[0.14] bg-surface-elevated px-4 text-sm font-medium text-neutral-100 transition-colors duration-150 ease-out hover:border-white/[0.22] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
                      >
                        {bookingCta.label}
                      </a>
                    )}
                    {telegramUrl && isActiveForChat && (
                      <a
                        href={telegramUrl}
                        target="_blank"
                        rel="noopener"
                        className="inline-flex min-h-11 w-full items-center justify-center rounded-full border border-white/[0.14] bg-surface-elevated px-4 text-sm font-medium text-neutral-100 transition-colors duration-150 ease-out hover:border-white/[0.22] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
                      >
                        {tPublic('telegramCta.label')}
                      </a>
                    )}
                  </>
                )}
              </div>
            )}
            {agentBio && (
              <p className="mt-4 line-clamp-4 text-xs leading-relaxed text-neutral-400 sm:text-sm">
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
        </aside>
      </section>

      {/* Mobile agent card (md:hidden) */}
      <section className="mt-10 md:hidden" data-testid="mobile-agent-card">
        <div className={LISTING_CARD}>
          <Link
            href={agentProfilePath}
            className="group flex items-center gap-3 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
          >
            <AgentAvatar
              name={agent.displayName}
              src={avatarUrl}
              className="h-12 w-12 bg-surface-elevated font-display text-base font-semibold text-sand-200 ring-1 ring-white/10"
            />
            <div className="min-w-0">
              <div className="truncate text-base font-semibold text-neutral-50 underline-offset-4 group-hover:underline">
                {agent.displayName}
              </div>
              {(agentSpecialty || agent.city) && (
                <div className="mt-0.5 truncate text-xs text-neutral-400">
                  {[...new Set([agentSpecialty, agent.city])].filter(Boolean).join(' · ')}
                </div>
              )}
            </div>
          </Link>
          {agentBio && (
            <p className="mt-3 text-sm leading-relaxed text-neutral-300">
              {agentBio}
            </p>
          )}
          {telegramUrl && isActiveForChat && (
            <a
              href={telegramUrl}
              target="_blank"
              rel="noopener"
              className="mt-4 inline-flex min-h-11 w-full items-center justify-center rounded-full border border-white/[0.14] bg-surface-elevated px-4 text-sm font-medium text-neutral-100 transition-colors duration-150 ease-out hover:border-white/[0.22] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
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
      </section>

      {/* More properties from this agent */}
      {otherActiveListings.length > 0 && (
        <section className="mt-12 border-t border-white/[0.08] pt-8" data-testid="more-from-agent">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <h2 className="font-display text-xl font-semibold tracking-tight text-neutral-50">
              {tPublic('moreFromAgent', { agent: agent.displayName })}
            </h2>
            <Link
              href={agentProfilePath}
              className="text-sm font-medium text-sand-200 underline-offset-4 hover:text-sand-100 hover:underline"
            >
              {tPublic('seeAgentActiveListings', { agent: agent.displayName })}
            </Link>
          </div>
          <ul className="mt-5 grid grid-cols-1 gap-5 sm:grid-cols-2 md:grid-cols-3">
            {otherActiveListings.map((other) => {
              const otherHref = other.publicSlug
                ? `/${locale}/p/${other.publicSlug}`
                : `/${locale}/u/${slug}/listings/${other.slug}`;
              const facts = [
                other.beds !== null ? `${other.beds} ${tPublicListing('beds')}` : null,
                other.baths !== null ? `${other.baths} ${tPublicListing('baths')}` : null,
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

      {/* Phone contact bar: price + primary CTA + booking pinned to the bottom so
          conversion actions are one thumb away from anywhere on the page. */}
      {mobileBar && (
        <div
          data-testid="listing-mobile-cta"
          data-cookie-consent-avoid-bottom="true"
          className="fixed inset-x-0 bottom-0 z-40 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-white/[0.08] bg-canvas/95 px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] backdrop-blur-md md:hidden"
        >
          {listing.priceCents !== null && (
            <div className="min-w-0 max-w-full">
              <div className="truncate font-display text-base font-semibold tabular-nums tracking-tight text-sand-200">
                {formatPrice(listing.priceCents, listing.currency, locale)}
              </div>
              {listing.operationType === 'rent' && (
                <div className="text-xs text-neutral-400">{tPublicListing('perMonth')}</div>
              )}
            </div>
          )}
          {/* On a narrow phone the buttons take a line of their own. */}
          <div className="flex min-w-0 flex-1 basis-60 items-stretch gap-2">
            {showSeeAgentActiveCta ? (
              <Link
                href={agentProfilePath}
                className="inline-flex min-h-11 min-w-0 flex-1 items-center justify-center rounded-full bg-sand-200 px-3 py-1.5 text-center leading-tight text-sm font-medium text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
              >
                {tPublic('seeAgentActiveListings', { agent: agent.displayName })}
              </Link>
            ) : (
              <>
                {bookingCta && (
                  <a
                    href={bookingCta.href}
                    className="inline-flex min-h-11 min-w-0 flex-1 items-center justify-center rounded-full border border-white/[0.14] bg-surface-elevated px-3 py-1.5 text-center leading-tight text-sm font-medium text-neutral-100 transition-colors duration-150 ease-out hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
                  >
                    {bookingCta.label}
                  </a>
                )}
                {waUrl ? (
                  <TrackedWhatsAppLink
                    href={waUrl}
                    listingId={listing.id}
                    demo={Boolean(demo)}
                    className="inline-flex min-h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-full bg-[#15803d] px-3 py-1.5 text-center leading-tight text-sm font-medium text-white transition-colors duration-150 ease-out hover:bg-[#166534] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
                  >
                    <WhatsAppGlyph />
                    {tPublic('waCta.label')}
                  </TrackedWhatsAppLink>
                ) : showOpenChatPrimary ? (
                  <OpenChatCtaButton
                    listingId={listing.id}
                    demo={Boolean(demo)}
                    label={tPublicListing('chat.bubble')}
                    data-testid="mobile-open-chat-cta"
                    className="inline-flex min-h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-full bg-sand-200 px-3 py-1.5 text-center leading-tight text-sm font-medium text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
                  />
                ) : null}
              </>
            )}
          </div>
        </div>
      )}

      {/* VIS-01: sold/rented never get on-listing AI chat (API requires active).
          Demo showcase always allows chat. */}
      {(demo || listing.status === 'active') && (
      <ListingChat
        avoidMobileBottomBar={mobileBar}
        listingId={listing.id}
        listingSlug={listingSlug}
        agentName={agent.displayName}
        waUrl={waUrl}
        turnstileSiteKey={env.turnstileSiteKey}
        turnstileLang={env.turnstileLang}
        locale={locale}
        enableReset={!!demo}
        demo={!!demo}
        labels={{
          bubble: tPublicListing('chat.bubble'),
          close: tPublicListing('chat.close'),
          greeting: (agent.webChatAiEnabled ?? true) && aiConfigured
            ? tPublicListing('chat.greeting', { agent: agent.displayName })
            : tPublicListing('chat.greetingAiOff', { agent: agent.displayName }),
          placeholder: tPublicListing('chat.placeholder'),
          send: tPublicListing('chat.send'),
          verifying: tPublicListing('chat.verifying'),
          verificationFailed: tPublicListing('chat.verificationFailed'),
          verificationRetry: tPublicListing('chat.verificationRetry'),
          // On the demo the agent is "Realtor Demo" and no human staffs the
          // inbox, so the personal-reply promise ("{agent} will reply") is a
          // lie. Use AI-forward demo copy that sells the WhatsApp hand-off.
          captureTitle: tPublicListing(demo ? 'chat.captureTitleDemo' : 'chat.captureTitle'),
          captureTitleNoWa: tPublicListing('chat.captureTitleNoWa'),
          captureBody: demo
            ? tPublicListing('chat.captureBodyDemo')
            : tPublicListing('chat.captureBody', { agent: agent.displayName }),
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
          (agent.webChatAiEnabled ?? true) && aiConfigured
            ? tPublic('disclosure', { agent: agent.displayName, brand })
            : undefined
        }
        cta={demo ? { href: demo.getYourOwnHref, label: demo.getYourOwnLabel } : undefined}
        legal={publicFooterLegal(locale, {
          terms: tPublic('footer.terms'),
          privacy: tPublic('footer.privacy'),
        })}
      />
    </main>
    </>
  );
}

function Stat({
  label,
  value,
}: {
  label: string;
  value: string | number;
}) {
  return (
    <div className="border-l border-white/[0.08] pl-3">
      <dt className={EYEBROW}>
        {label}
      </dt>
      <dd className="mt-1 font-mono text-sm font-medium tabular-nums text-neutral-100">{value}</dd>
    </div>
  );
}

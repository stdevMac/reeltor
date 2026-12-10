import Link from 'next/link';
import { ArrowRight, Camera, Image as ImageIcon } from '@phosphor-icons/react/dist/ssr';
import {
  publicListingTitle,
  getMarketProfile,
  resolveMarket,
  type ListingStatus as ListingStatusValue,
} from '@reeltor/listings';
import { formatPrice } from '@/lib/format-price';
import { formatAreaUnit } from '@/lib/format-area';
import { languageName } from '@/lib/language-name';
import { AgentAvatar } from '@/components/public/agent-avatar';
import { WhatsAppGlyph } from '@/components/public/whatsapp-glyph';
import {
  LISTING_EYEBROW,
  LISTING_MEDIA_BADGE,
} from '@/components/public/listing-chrome';
import { publicHostName } from '@/lib/public-url';
import { itemListJsonLd, serializeJsonLd } from '@/lib/structured-data';
import { AgentJsonLd } from '@/app/[locale]/u/[slug]/_jsonld';
import { StatusBadge } from '@/app/[locale]/_components/status-badge';
import {
  AgentTrustSignals,
  hasAgentTrustSignals,
} from '@/components/public/agent-trust-signals';
import { DemoCta, type DemoCtaConfig } from '@/components/public/demo-cta';
import { PublicFooter, publicFooterLegal } from '@/components/public/public-footer';
import type { AgentProfilePageData } from '@/lib/public-page-loaders';
import type { DemoAgentCopy } from '@/lib/demo-agent-copy';

export type { DemoCtaConfig };

export function AgentProfileView({
  data,
  locale,
  slug,
  t,
  demo,
  demoAgentCopy,
  brand = 'Realtor',
}: {
  data: AgentProfilePageData;
  locale: string;
  slug: string;
  t: {
    // Value-bag type mirrors next-intl's Translator signature so the route can
    // pass the getTranslations() results straight through without a cast.
    listings: (k: string, v?: Record<string, string | number | Date>) => string;
    public: (k: string, v?: Record<string, string | number | Date>) => string;
  };
  demo?: DemoCtaConfig;
  demoAgentCopy?: DemoAgentCopy;
  brand?: string;
}) {
  const tListings = t.listings;
  const tPublic = t.public;
  const {
    profile,
    listings,
    visibleCount,
    avatarUrl,
    voiceSampleUrl,
    agentTrustFields,
    waPhone,
    ctaHref,
    listingPhotos,
  } = data;
  const displaySpecialty = demoAgentCopy?.specialty ?? profile.specialty;
  // "Sample listings in Buenos Aires · Buenos Aires" reads as a bug; drop the
  // city when the specialty line already names it.
  const cityRedundant =
    !!displaySpecialty &&
    !!profile.city &&
    displaySpecialty.toLowerCase().includes(profile.city.trim().toLowerCase());
  const subtitle = [displaySpecialty, cityRedundant ? null : profile.city]
    .filter(Boolean)
    .join(' · ');
  const displayBio = demoAgentCopy?.bio ?? profile.bio;
  const displayTrustFields = demoAgentCopy?.businessHours
    ? { ...agentTrustFields, businessHours: demoAgentCopy.businessHours }
    : agentTrustFields;

  return (
    <>
      {/* DemoCta — full-width sticky bar rendered ABOVE main so it spans the
          viewport edge-to-edge; renders only in demo mode, so /u stays
          byte-identical when demo is undefined (a falsy fragment child emits
          nothing). */}
      {demo && <DemoCta {...demo} />}
      <main className="mx-auto max-w-[1100px] px-6 py-8 sm:py-10 lg:px-10">
      {/* JSON-LD structured data — schema.org */}
      <AgentJsonLd
        profile={{
          displayName: profile.displayName,
          bio: displayBio,
          specialty: displaySpecialty,
          city: profile.city,
          avatarUrlAbsolute: avatarUrl,
          telephone: waPhone,
          instagramHandle: profile.instagramHandle,
          tiktokHandle: profile.tiktokHandle,
          organizationName: brand,
          languages: profile.languages,
          areasServed: displayTrustFields.areasServed,
        }}
        url={`https://${publicHostName()}/${locale}/u/${profile.slug}`}
      />
      {!demo && listings.length > 0 && (
        <script
          type="application/ld+json"
          // eslint-disable-next-line react/no-danger
          dangerouslySetInnerHTML={{
            __html: serializeJsonLd(
              itemListJsonLd(
                profile.displayName,
                listings.map((l) => {
                  const origin = `https://${publicHostName()}`;
                  const photo = listingPhotos[l.id]?.thumbUrl ?? null;
                  const image = photo
                    ? photo.startsWith('/')
                      ? `${origin}${photo}`
                      : photo
                    : null;
                  const url = l.publicSlug
                    ? `${origin}/${locale}/p/${l.publicSlug}`
                    : `${origin}/${locale}/u/${profile.slug}/listings/${l.slug}`;
                  return {
                    name: publicListingTitle(l),
                    url,
                    image,
                  };
                }),
              ),
            ),
          }}
        />
      )}
      <header className="border-b border-white/[0.08] pb-8 text-center">
        <AgentAvatar
          name={profile.displayName}
          src={avatarUrl}
          className="mx-auto h-20 w-20 border border-sand-300/35 bg-surface-elevated font-display text-2xl font-semibold tracking-tight text-sand-100 sm:h-24 sm:w-24 sm:text-3xl"
        />
        <h1 className="mt-4 font-display text-3xl font-semibold leading-tight tracking-tight text-neutral-50 sm:text-4xl">
          {profile.displayName}
        </h1>
        {subtitle && (
          <p className="mt-2 text-sm text-neutral-400 sm:text-base">{subtitle}</p>
        )}
        {profile.languages.length > 0 && (
          <div className="mt-3 flex flex-wrap justify-center gap-2">
            {profile.languages.map((lang) => (
              <span
                key={lang}
                className="rounded-md border border-white/[0.08] bg-surface-elevated px-2.5 py-1 text-xs text-neutral-300"
              >
                {languageName(locale, lang)}
              </span>
            ))}
          </div>
        )}
        {displayBio && (
          <p className="mx-auto mt-4 max-w-[56ch] text-balance text-sm leading-relaxed text-neutral-300 sm:text-base">
            {displayBio}
          </p>
        )}
        {hasAgentTrustSignals(displayTrustFields) && (
          <div className="mt-5">
            <AgentTrustSignals
              align="center"
              fields={displayTrustFields}
              labels={{
                licensePrefix: tPublic('trust.licensePrefix'),
                areasTitle: tPublic('trust.areasTitle'),
                hoursTitle: tPublic('trust.hoursTitle'),
                followLabel: tPublic('trust.followLabel'),
              }}
            />
          </div>
        )}
        {voiceSampleUrl && (
          <div className="mt-6 inline-flex max-w-full flex-wrap items-center gap-3 rounded-xl border border-sand-300/25 bg-surface-elevated px-3.5 py-2">
            <span className="text-xs font-medium text-sand-200">
              {tPublic('voiceSampleLabel')}
            </span>
            <audio
              controls
              preload="none"
              src={voiceSampleUrl}
              className="h-8 w-full sm:w-auto"
              aria-label={tPublic('voiceSampleAria', {
                agent: profile.displayName,
              })}
            />
          </div>
        )}
        {ctaHref && (
          <div id="message-agent" className="mt-8 scroll-mt-24">
            <a
              href={ctaHref}
              target="_blank"
              rel="noopener"
              className="inline-flex min-h-11 items-center gap-2.5 rounded-full bg-[#15803d] px-7 py-3 text-sm font-medium text-white transition-colors duration-150 ease-out hover:bg-[#166534] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas sm:text-base"
            >
              <WhatsAppGlyph />
              {tPublic('waCta.label')}
            </a>
          </div>
        )}
      </header>

      <section className="mt-8">
        <div className="flex items-baseline justify-between gap-4 border-b border-white/[0.06] pb-3.5">
          <h2 className="text-sm font-medium text-sand-200">
            {tPublic('browseListings')}
          </h2>
          {visibleCount > 0 && (
            <span className="font-mono text-xs tabular-nums text-neutral-400">
              {tListings('count', { count: visibleCount })}
            </span>
          )}
        </div>

        {visibleCount === 0 ? (
          <EmptyListings
            label={tPublic(
              ctaHref ? 'noListingsBuyerBody' : 'noListingsBuyerBodyNoWhatsapp',
              { agent: profile.displayName },
            )}
            cta={tPublic('messageAgentCta', { agent: profile.displayName })}
            // M2: only render the "message agent" button when the header CTA
            // it scrolls to (#message-agent) actually exists; otherwise it is a
            // dead anchor.
            ctaVisible={ctaHref != null}
          />
        ) : (
          <ul className="mt-6 grid grid-cols-1 gap-5 md:grid-cols-2">
            {listings.map((l) => {
              const photoData = listingPhotos[l.id];
              return (
                <li key={l.id}>
                  <Link
                    href={
                      demo
                        ? `${demo.listingHrefBase}/${l.slug}`
                        : `/${locale}/u/${slug}/listings/${l.slug}`
                    }
                    className="group flex h-full flex-col overflow-hidden rounded-2xl border border-white/[0.08] bg-surface transition-colors duration-150 ease-out hover:border-white/[0.16] hover:bg-surface-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
                  >
                    {/* Photo thumbnail */}
                    <div className="relative h-52 w-full flex-none overflow-hidden bg-surface-elevated">
                      {photoData?.thumbUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={photoData.thumbUrl}
                          srcSet={photoData.thumbSrcSet}
                          sizes="(min-width: 1024px) 360px, (min-width: 640px) 50vw, 100vw"
                          alt={publicListingTitle(l)}
                          className="h-full w-full object-cover"
                          loading="lazy"
                          decoding="async"
                        />
                      ) : (
                        /* Placeholder when no photos exist */
                        <div className="flex h-full w-full items-center justify-center">
                          <ImageIcon size={36} weight="thin" className="text-neutral-500" aria-hidden="true" />
                        </div>
                      )}
                      {/* Status badge overlaid on the photo */}
                      <div className="absolute left-3 top-3">
                        <StatusBadge
                          status={l.status as ListingStatusValue}
                          label={tListings(
                            `status.${l.status}` as 'status.active',
                          )}
                        />
                      </div>
                      {/* Photo count badge — shown when there are photos */}
                      {photoData && photoData.photoCount > 1 && (
                        <div className={`absolute bottom-3 right-3 ${LISTING_MEDIA_BADGE}`}>
                          <Camera size={13} aria-hidden="true" />
                          <span>{photoData.photoCount}</span>
                        </div>
                      )}
                    </div>

                    {/* Card body */}
                    <div className="flex flex-1 flex-col p-6">
                      <div className="font-display text-lg font-medium leading-snug tracking-tight text-neutral-50">
                        {publicListingTitle(l)}
                      </div>
                      {(l.beds !== null || l.baths !== null || l.m2 !== null) && (
                        <dl className="mt-4 grid grid-cols-1 gap-3 border-t border-white/[0.06] pt-4 sm:grid-cols-3">
                          {l.beds !== null && (
                            <Stat label={tListings('field.beds')} value={l.beds} />
                          )}
                          {l.baths !== null && (
                            <Stat label={tListings('field.baths')} value={l.baths} />
                          )}
                          {l.m2 !== null && (
                            <Stat
                              label={tListings('field.m2')}
                              value={formatAreaUnit(
                                l.m2,
                                getMarketProfile(
                                  resolveMarket(l.market, profile.market),
                                ).areaUnit,
                                locale,
                              )}
                            />
                          )}
                        </dl>
                      )}
                      {l.priceCents !== null && (
                        <div className="mt-auto pt-5 font-display text-xl font-semibold tabular-nums tracking-tight text-sand-200">
                          {formatPrice(l.priceCents, l.currency, locale)}
                        </div>
                      )}
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>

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
          agent: profile.displayName,
          brand,
        })}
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

function EmptyListings({
  label,
  cta,
  ctaVisible,
}: {
  label: string;
  cta: string;
  ctaVisible: boolean;
}) {
  return (
    <div className="mt-8 rounded-2xl border border-white/[0.08] bg-surface p-6">
      <p className="max-w-[58ch] text-base leading-relaxed text-neutral-300">
        {label}
      </p>
      {ctaVisible && (
        <a
          href="#message-agent"
          className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-full bg-sand-200 px-5 py-2.5 text-sm font-medium text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
        >
          <span>{cta}</span>
          <ArrowRight size={15} aria-hidden="true" />
        </a>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="border-l border-white/[0.08] pl-3">
      <dt className={LISTING_EYEBROW}>
        {label}
      </dt>
      <dd className="mt-0.5 font-mono text-sm font-medium tabular-nums text-neutral-100">{value}</dd>
    </div>
  );
}

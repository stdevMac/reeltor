import Link from 'next/link';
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
      <header className="border-b border-white/[0.06] pb-8 text-center">
        <AgentAvatar
          name={profile.displayName}
          src={avatarUrl}
          className="mx-auto h-20 w-20 border-2 border-sand-300/40 bg-sand-300/[0.06] font-display text-[28px] font-semibold tracking-tight text-sand-100 shadow-[0_0_40px_rgba(212,190,152,0.08)] sm:h-24 sm:w-24 sm:text-[32px]"
        />
        <h1 className="mt-4 font-display text-[32px] font-semibold leading-[1.08] tracking-tighter text-neutral-50 sm:text-[40px]">
          {profile.displayName}
        </h1>
        {subtitle && (
          <p className="mt-2 text-[14.5px] text-neutral-400">{subtitle}</p>
        )}
        {profile.languages.length > 0 && (
          <div className="mt-3 flex flex-wrap justify-center gap-2">
            {profile.languages.map((lang) => (
              <span
                key={lang}
                className="rounded-full border border-white/10 bg-white/[0.03] px-3 py-1 text-[12px] text-neutral-400"
              >
                {languageName(locale, lang)}
              </span>
            ))}
          </div>
        )}
        {displayBio && (
          <p className="mx-auto mt-3.5 max-w-[56ch] text-balance text-[15px] leading-[1.6] text-neutral-300 sm:text-[16px]">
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
          <div className="mt-6 inline-flex max-w-full flex-wrap items-center gap-3 rounded-full border border-sand-300/30 bg-sand-300/[0.04] px-3 py-1.5">
            <span className="text-[11.5px] font-medium uppercase tracking-[0.1em] text-sand-200">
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
              className="inline-flex min-h-11 items-center gap-2.5 rounded-full bg-[#15803d] px-7 py-3 text-[15px] font-medium text-white shadow-lg shadow-emerald-900/20 transition hover:bg-[#166534] active:scale-[0.98]"
            >
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="h-[18px] w-[18px] flex-none" aria-hidden="true"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z" /></svg>
              {tPublic('waCta.label')}
            </a>
          </div>
        )}
      </header>

      <section className="mt-8">
        <div className="flex items-baseline justify-between gap-4 border-b border-white/[0.05] pb-3.5">
          <h2 className="text-[11.5px] font-medium uppercase tracking-[0.1em] text-sand-200">
            {tPublic('browseListings')}
          </h2>
          {visibleCount > 0 && (
            <span className="text-[12.5px] text-neutral-400">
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
          <ul className="mt-5 grid grid-cols-1 gap-5 md:grid-cols-2">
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
                    className="group flex h-full flex-col overflow-hidden rounded-[24px] border border-white/[0.06] bg-white/[0.015] transition hover:border-white/[0.12] hover:bg-white/[0.025]"
                  >
                    {/* Photo thumbnail */}
                    <div className="relative h-[200px] w-full flex-none overflow-hidden bg-white/[0.03]">
                      {photoData?.thumbUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={photoData.thumbUrl}
                          srcSet={photoData.thumbSrcSet}
                          sizes="(min-width: 1024px) 360px, (min-width: 640px) 50vw, 100vw"
                          alt={publicListingTitle(l)}
                          className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]"
                          loading="lazy"
                          decoding="async"
                        />
                      ) : (
                        /* Placeholder when no photos exist */
                        <div className="flex h-full w-full items-center justify-center">
                          <svg
                            xmlns="http://www.w3.org/2000/svg"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            className="h-10 w-10 text-white/10"
                            aria-hidden="true"
                          >
                            <rect x="3" y="3" width="18" height="18" rx="2" />
                            <circle cx="8.5" cy="8.5" r="1.5" />
                            <polyline points="21 15 16 10 5 21" />
                          </svg>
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
                        <div className="absolute bottom-3 right-3 flex items-center gap-1 rounded-full bg-black/60 px-2 py-1 backdrop-blur-sm">
                          <svg
                            xmlns="http://www.w3.org/2000/svg"
                            viewBox="0 0 20 20"
                            fill="currentColor"
                            className="h-3 w-3 text-white/70"
                            aria-hidden="true"
                          >
                            <path
                              fillRule="evenodd"
                              d="M1 8a2 2 0 0 1 2-2h.93a2 2 0 0 0 1.664-.89l.812-1.22A2 2 0 0 1 8.07 3h3.86a2 2 0 0 1 1.664.89l.812 1.22A2 2 0 0 0 16.07 6H17a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8Zm13.5 3a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0ZM10 14a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z"
                              clipRule="evenodd"
                            />
                          </svg>
                          <span className="text-[11px] font-medium text-white/85">
                            {photoData.photoCount}
                          </span>
                        </div>
                      )}
                    </div>

                    {/* Card body */}
                    <div className="flex flex-1 flex-col p-6">
                      <div className="font-display text-[19px] font-medium leading-[1.25] tracking-tight text-neutral-50 group-hover:text-neutral-50">
                        {publicListingTitle(l)}
                      </div>
                      <div className="mt-4 grid grid-cols-3 gap-3">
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
                      </div>
                      {l.priceCents !== null && (
                        <div className="mt-auto pt-5 font-display text-[19px] font-semibold tracking-tight text-sand-200">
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
    <div className="mt-10 rounded-[24px] border border-white/[0.06] bg-white/[0.015] p-7">
      <p className="max-w-[58ch] text-[15px] leading-relaxed text-neutral-300">
        {label}
      </p>
      {ctaVisible && (
        <a
          href="#message-agent"
          className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-full bg-sand-200 px-4 py-2 text-[13.5px] font-medium text-neutral-950 transition active:scale-[0.98] hover:bg-sand-100"
        >
          {cta} →
        </a>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-3.5 py-3">
      <div className="text-[11px] font-medium uppercase tracking-[0.08em] text-neutral-400">
        {label}
      </div>
      <div className="mt-1 text-[15px] font-medium text-neutral-100">{value}</div>
    </div>
  );
}

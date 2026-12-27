import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { ArrowLeft } from '@phosphor-icons/react/dist/ssr';
import { eq } from 'drizzle-orm';
import { db, listings, agentProfile, whatsappSessions } from '@reeltor/db';
import { computeOpenSlots } from '@reeltor/scheduling';
import {
  getListingPhotoSummaries,
  isPubliclyServeable,
  projectPublic,
  publicListingTitle,
  workJidToE164,
} from '@reeltor/listings';
import { publicDownload } from '@reeltor/storage-notify/r2';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';
import { turnstileLang } from '@/lib/turnstile-lang';
import { formatPrice } from '@/lib/format-price';
import { publicCoverUrl } from '@/lib/public-cover';
import { publicListingHeadline } from '@/lib/public-listing-headline';
import { publicOrigin } from '@/lib/public-url';
import { buildWaUrl } from '@/lib/wa-deep-link';
import { AgentAvatar } from '@/components/public/agent-avatar';
import { LISTING_EYEBROW } from '@/components/public/listing-chrome';
import { PublicFooter, publicFooterLegal } from '@/components/public/public-footer';
import { BookingForm } from './BookingForm';

interface Props {
  params: Promise<{ slug: string; locale: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'booking' });
  // The locale root layout's canonical points at the locale home; on a
  // noindex booking page that reads as "this IS the home page". Clear it.
  return {
    title: t('heading'),
    robots: { index: false, follow: true },
    alternates: { canonical: null },
  };
}

export default async function BookPage(props: Props) {
  const { slug, locale } = await props.params;
  const [t, tPublic, tListings, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'booking' }),
    getTranslations({ locale, namespace: 'publicSite' }),
    getTranslations({ locale, namespace: 'listings' }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);

  const [row] = await db
    .select()
    .from(listings)
    .where(eq(listings.publicSlug, slug))
    .limit(1);

  if (!row || !row.acceptsViewings || !isPubliclyServeable(row)) notFound();
  // Same per-field visibility as the listing page: a hidden price, address or
  // neighborhood must not reappear on the booking card.
  const listing = projectPublic(row);

  const [[profile], [waRow], summaries, slots] = await Promise.all([
    db
      .select({
        tz: agentProfile.timezone,
        market: agentProfile.market,
        displayName: agentProfile.displayName,
        avatarR2Key: agentProfile.avatarR2Key,
      })
      .from(agentProfile)
      .where(eq(agentProfile.userId, row.userId))
      .limit(1),
    db
      .select({ workJid: whatsappSessions.workJid })
      .from(whatsappSessions)
      .where(eq(whatsappSessions.userId, row.userId))
      .limit(1),
    getListingPhotoSummaries([listing.id], { publicOnly: true }).catch(() => null),
    computeOpenSlots(row.userId, {
      workspaceOrgId: row.orgId,
    }),
  ]);

  let avatarUrl: string | null = null;
  if (profile?.avatarR2Key) {
    try {
      avatarUrl = await publicDownload(profile.avatarR2Key, 3600);
    } catch {
      avatarUrl = null;
    }
  }

  const brand = instance.productName || 'Realtor';
  const agentName = profile?.displayName ?? brand;
  const listingTitle = publicListingTitle(listing, locale);
  const headline = publicListingHeadline({
    disposition: listing.disposition,
    neighborhood: listing.neighborhood,
    fallbackTitle: listingTitle,
  });
  const priceText = listing.priceCents
    ? formatPrice(listing.priceCents, listing.currency ?? 'USD', locale)
    : null;
  const operationLabel = listing.operationType
    ? tListings(`operationType.${listing.operationType}` as 'operationType.sale')
    : null;
  const photoSummary = summaries?.[listing.id];
  const coverPhotoUrl = photoSummary
    ? publicCoverUrl(listing.id, photoSummary.r2Key, 480)
    : null;

  const waPhone = workJidToE164(waRow?.workJid);
  const publicPageUrl = `${publicOrigin()}/${locale}/p/${slug}`;
  const waUrl = waPhone
    ? buildWaUrl({
        phoneE164: waPhone,
        message: tPublic('waCta.prefillListing', {
          agent: agentName,
          address: listingTitle,
          url: publicPageUrl,
          slug: listing.slug,
        }),
      })
    : null;

  const backToListingHref = `/${locale}/p/${slug}`;

  return (
    <div className="min-h-screen bg-canvas text-neutral-100">
      <div className="mx-auto max-w-md px-5 pt-8">
        <Link
          href={backToListingHref}
          className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
        >
          <ArrowLeft size={15} aria-hidden="true" />
          <span>{t('backToListing')}</span>
        </Link>

        {/* Compact property + agent context card */}
        <div className="mt-4 flex items-center gap-3.5 rounded-2xl border border-white/[0.08] bg-surface p-3.5">
          {coverPhotoUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={coverPhotoUrl}
              alt={headline}
              className="h-16 w-16 shrink-0 rounded-xl object-cover"
            />
          )}
          <div className="min-w-0 flex-1 space-y-1">
            {(operationLabel || priceText) && (
              <div className="flex flex-wrap items-center gap-2">
                {operationLabel && (
                  <span className={LISTING_EYEBROW}>{operationLabel}</span>
                )}
                {priceText && (
                  <span className="font-mono text-xs font-semibold tabular-nums text-sand-200">
                    {priceText}
                  </span>
                )}
              </div>
            )}
            <p className="truncate font-display text-sm font-semibold text-neutral-50">
              {headline}
            </p>
            <div className="flex items-center gap-2 pt-0.5">
              <AgentAvatar
                name={agentName}
                src={avatarUrl}
                className="h-5 w-5 bg-white/[0.06] text-[10px] font-semibold text-sand-200"
              />
              <span className="truncate text-xs text-neutral-400">
                {agentName}
              </span>
            </div>
          </div>
        </div>
      </div>

      <BookingForm
        listingId={listing.id}
        locale={locale}
        timezone={profile?.tz ?? 'UTC'}
        market={row.market ?? profile?.market ?? null}
        captchaProvider={instance.captcha.provider}
        turnstileSiteKey={
          instance.captcha.provider === 'turnstile'
            ? (instance.captcha.siteKey ?? null)
            : null
        }
        turnstileLang={turnstileLang(locale)}
        waUrl={waUrl}
        backToListingHref={backToListingHref}
        propertySummary={{
          title: headline,
          priceText,
          operationLabel,
        }}
        slots={slots.map((s) => ({
          startAt: s.startUtc.toISOString(),
          endAt: s.endUtc.toISOString(),
        }))}
        labels={{
          heading: t('heading'),
          requestedTitle: t('requestedTitle'),
          heldBody: t('heldBody'),
          heldBodyUntil: t('heldBodyUntil', { time: '{time}' }),
          heldBodyNeutral: t('heldBodyNeutral'),
          heldBodyUntilNeutral: t('heldBodyUntilNeutral', { time: '{time}' }),
          takenWarning: t('takenWarning'),
          noSlots: t('noSlots'),
          noSlotsHint: t('noSlotsHint'),
          requestTimeTitle: t('requestTimeTitle'),
          requestTimeHint: t('requestTimeHint'),
          preferredTimeLabel: t('preferredTimeLabel'),
          preferredTimePlaceholder: t('preferredTimePlaceholder'),
          requestTimeSubmit: t('requestTimeSubmit'),
          requestTimeSuccessTitle: t('requestTimeSuccessTitle'),
          requestTimeSuccessBody: t('requestTimeSuccessBody', { time: '{time}' }),
          whatsappCta: t('whatsappCta'),
          backToListing: t('backToListing'),
          confirmedSlotLabel: t('confirmedSlotLabel'),
          addToGoogleCalendar: t('addToGoogleCalendar'),
          downloadIcs: t('downloadIcs'),
          viewingEventTitle: t('viewingEventTitle'),
          manageViewingLink: t('manageViewingLink'),
          slotsLegend: t('slotsLegend'),
          slotAriaLabel: t('slotAriaLabel', { time: '{time}' }),
          nameLabel: t('nameLabel'),
          namePlaceholder: t('namePlaceholder'),
          whatsappLabel: t('whatsappLabel'),
          whatsappPlaceholder: t('whatsappPlaceholder'),
          phoneLabel: t('phoneLabel'),
          phonePlaceholder: t('phonePlaceholder'),
          phoneHelp: t('phoneHelp'),
          phoneError: t('phoneError'),
          verifying: t('verifying'),
          verificationHelp: t('verificationHelp'),
          verificationFailed: t('verificationFailed'),
          verificationRetry: t('verificationRetry'),
          showMoreSlots: t('showMoreSlots'),
          showFewerSlots: t('showFewerSlots'),
          submitting: t('submitting'),
          submit: t('submit'),
          genericError: t('genericError'),
          errorTooManyHolds: t('errorTooManyHolds'),
          errorAgentHoldsFull: t('errorAgentHoldsFull'),
          errorAssignedToAnotherAgent: t('errorAssignedToAnotherAgent'),
          rateLimited: t('rateLimited'),
          rateLimitedMinutes: t('rateLimitedMinutes', { minutes: '{minutes}' }),
        }}
      />
      <div className="mx-auto max-w-md px-5 pb-10">
        <PublicFooter
          homeHref={`/${locale}`}
          brand={brand}
          whatIs={tPublic('footer.whatIs', { brand })}
          poweredBy={tPublic('poweredBy', { brand })}
          rights={tPublic('footer.rights', {
            year: new Date().getFullYear(),
            brand,
          })}
          legal={publicFooterLegal(locale, {
            terms: tPublic('footer.terms'),
            privacy: tPublic('footer.privacy'),
          })}
        />
      </div>
    </div>
  );
}

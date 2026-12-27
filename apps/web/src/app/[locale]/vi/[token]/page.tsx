import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { eq } from 'drizzle-orm';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import {
  agentProfile,
  db,
  listings,
  viewings,
  whatsappSessions,
} from '@reeltor/db';
import {
  isPubliclyServeable,
  publicListingTitle,
  workJidToE164,
} from '@reeltor/listings';
import { PublicFooter, publicFooterLegal } from '@/components/public/public-footer';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';
import { publicOrigin } from '@/lib/public-url';
import { tzLabel } from '@/lib/tz-label';
import { buildWaUrl } from '@/lib/wa-deep-link';
import { ManageViewing } from './ManageViewing';

interface Props {
  params: Promise<{ locale: string; token: string }>;
}

const TOKEN_RE = /^[0-9a-f]{32}$/;

// Buyer viewing confirmation links carry a private token and must never be
// indexed or inherit the root layout's homepage canonical.
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'booking' });
  return {
    title: t('manageTitle'),
    robots: { index: false, follow: false },
    alternates: { canonical: null },
  };
}

export default async function ManageViewingPage({ params }: Props) {
  const { locale, token } = await params;
  setRequestLocale(locale);
  if (!TOKEN_RE.test(token)) notFound();

  const [t, tPublic, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'booking' }),
    getTranslations({ locale, namespace: 'publicSite' }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const brand = instance.productName || 'Realtor';

  const [row] = await db
    .select({
      id: viewings.id,
      startAt: viewings.startAt,
      endAt: viewings.endAt,
      status: viewings.status,
      listingId: viewings.listingId,
      userId: viewings.userId,
    })
    .from(viewings)
    .where(eq(viewings.buyerToken, token))
    .limit(1);
  if (!row) notFound();

  const [[listing], [profile], [waRow]] = await Promise.all([
    row.listingId
      ? db
          .select({
            label: listings.addressPublicPart,
            publicSlug: listings.publicSlug,
            slug: listings.slug,
            neighborhood: listings.neighborhood,
            propertyType: listings.propertyType,
            acceptsViewings: listings.acceptsViewings,
            status: listings.status,
            isPublished: listings.isPublished,
            isSample: listings.isSample,
            isDemo: listings.isDemo,
          })
          .from(listings)
          .where(eq(listings.id, row.listingId))
          .limit(1)
      : Promise.resolve([]),
    db
      .select({
        timezone: agentProfile.timezone,
        displayName: agentProfile.displayName,
      })
      .from(agentProfile)
      .where(eq(agentProfile.userId, row.userId))
      .limit(1),
    db
      .select({ workJid: whatsappSessions.workJid })
      .from(whatsappSessions)
      .where(eq(whatsappSessions.userId, row.userId))
      .limit(1),
  ]);

  const whenText = new Intl.DateTimeFormat(locale, {
    timeZone: profile?.timezone ?? 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(row.startAt);
  const zoneText = tzLabel(profile?.timezone ?? 'UTC', row.startAt);

  const startAtIso = row.startAt.toISOString();
  const endAtIso = (
    row.endAt ?? new Date(row.startAt.getTime() + 30 * 60_000)
  ).toISOString();

  // Rescheduling cancels first and then opens the booking page, so only offer it
  // when that page will actually open (it 404s for a sold, unpublished or
  // no-longer-bookable listing and the buyer would lose the viewing for nothing).
  const rescheduleHref =
    listing?.publicSlug &&
    listing.acceptsViewings &&
    isPubliclyServeable(listing)
      ? `/${locale}/p/${listing.publicSlug}/book`
      : null;

  const waPhone = workJidToE164(waRow?.workJid);
  const agentName = profile?.displayName ?? brand;
  const waUrl = waPhone
    ? buildWaUrl({
        phoneE164: waPhone,
        message:
          listing?.publicSlug && listing.slug
            ? tPublic('waCta.prefillListing', {
                agent: agentName,
                address: publicListingTitle({
                  addressPublicPart: listing.label,
                  neighborhood: listing.neighborhood,
                  propertyType: listing.propertyType,
                  slug: listing.slug,
                }, locale),
                url: `${publicOrigin()}/${locale}/p/${listing.publicSlug}`,
                slug: listing.slug,
              })
            : tPublic('waCta.prefillProfile', {
                agent: agentName,
                url: `${publicOrigin()}/${locale}`,
                brand,
              }),
      })
    : null;

  return (
    <div className="min-h-screen bg-canvas text-neutral-100">
      <div className="mx-auto max-w-md px-5 py-10">
        {['pending', 'confirmed'].includes(row.status) ? (
          <ManageViewing
            token={token}
            statusText={t(row.status === 'confirmed' ? 'manageConfirmed' : 'managePending')}
            whenText={zoneText ? `${whenText} · ${zoneText}` : whenText}
            past={row.startAt.getTime() < Date.now()}
            listingLabel={listing?.label ?? null}
            rescheduleHref={rescheduleHref}
            startAtIso={startAtIso}
            endAtIso={endAtIso}
            waUrl={waUrl}
            labels={{
              manageTitle: t('manageTitle'),
              manageCancel: t('manageCancel'),
              manageCancelConfirm: t('manageCancelConfirm'),
              manageCancelled: t('manageCancelled'),
              manageReschedule: t('manageReschedule'),
              manageRescheduleConfirm: t('manageRescheduleConfirm'),
              manageRescheduling: t('manageRescheduling'),
              manageWhen: t('manageWhen'),
              manageWhere: t('manageWhere'),
              manageCancelError: t('manageCancelError'),
              addToGoogleCalendar: t('addToGoogleCalendar'),
              downloadIcs: t('downloadIcs'),
              whatsappCta: t('whatsappCta'),
              viewingEventTitle: t('viewingEventTitle'),
            }}
          />
        ) : (
          <p className="text-sm text-neutral-300">{t('manageNotFound')}</p>
        )}
      </div>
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

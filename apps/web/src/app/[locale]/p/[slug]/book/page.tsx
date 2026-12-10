import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { ArrowLeft } from '@phosphor-icons/react/dist/ssr';
import { eq } from 'drizzle-orm';
import { db, listings, agentProfile } from '@reeltor/db';
import { computeOpenSlots } from '@reeltor/scheduling';
import { isPubliclyServeable } from '@reeltor/listings';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';
import { turnstileLang } from '@/lib/turnstile-lang';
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
  const [t, tPublic, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'booking' }),
    getTranslations({ locale, namespace: 'publicSite' }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);

  const [listing] = await db
    .select({
      id: listings.id,
      userId: listings.userId,
      orgId: listings.orgId,
      accepts: listings.acceptsViewings,
      status: listings.status,
      isPublished: listings.isPublished,
      isSample: listings.isSample,
      isDemo: listings.isDemo,
      market: listings.market,
    })
    .from(listings)
    .where(eq(listings.publicSlug, slug))
    .limit(1);

  if (!listing || !listing.accepts || !isPubliclyServeable(listing)) notFound();

  const [profile] = await db
    .select({ tz: agentProfile.timezone })
    .from(agentProfile)
    .where(eq(agentProfile.userId, listing.userId))
    .limit(1);

  const slots = await computeOpenSlots(listing.userId, {
    workspaceOrgId: listing.orgId,
  });

  return (
    <div className="min-h-screen bg-canvas text-neutral-100">
      <div className="mx-auto max-w-md px-5 pt-8">
        <Link
          href={`/${locale}/p/${slug}`}
          className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
        >
          <ArrowLeft size={15} aria-hidden="true" />
          <span>{t('backToListing')}</span>
        </Link>
      </div>
      <BookingForm
        listingId={listing.id}
        locale={locale}
        timezone={profile?.tz ?? 'UTC'}
        market={listing.market}
        turnstileSiteKey={instance.captcha.provider === 'turnstile' ? (instance.captcha.siteKey ?? null) : null}
        turnstileLang={turnstileLang(locale)}
        slots={slots.map((s) => ({
          startAt: s.startUtc.toISOString(),
          endAt: s.endUtc.toISOString(),
        }))}
        labels={{
          heading: t('heading'),
          requestedTitle: t('requestedTitle'),
          heldBody: t('heldBody'),
          heldBodyUntil: t('heldBodyUntil', { time: '{time}' }),
          takenWarning: t('takenWarning'),
          noSlots: t('noSlots'),
          noSlotsHint: t('noSlotsHint'),
          slotsLegend: t('slotsLegend'),
          slotAriaLabel: t('slotAriaLabel', { time: '{time}' }),
          nameLabel: t('nameLabel'),
          namePlaceholder: t('namePlaceholder'),
          whatsappLabel: t('whatsappLabel'),
          whatsappPlaceholder: t('whatsappPlaceholder'),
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
          rateLimited: t('rateLimited'),
          rateLimitedMinutes: t('rateLimitedMinutes', { minutes: '{minutes}' }),
        }}
      />
      <div className="mx-auto max-w-md px-5 pb-10">
        <PublicFooter
          homeHref={`/${locale}`}
          brand={instance.productName || 'Realtor'}
          whatIs={tPublic('footer.whatIs', {
            brand: instance.productName || 'Realtor',
          })}
          poweredBy={tPublic('poweredBy', {
            brand: instance.productName || 'Realtor',
          })}
          rights={tPublic('footer.rights', {
            year: new Date().getFullYear(),
            brand: instance.productName || 'Realtor',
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

import { listingLabel } from '@/lib/listing-label';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft } from '@phosphor-icons/react/dist/ssr';
import { asc, eq } from 'drizzle-orm';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { agentProfile, db, listingPhotos, users } from '@reeltor/db';
import {
  getListingForViewers,
  getMarketProfile,
  getReadyVideoForListing,
} from '@reeltor/listings';
import { publicDownload } from '@reeltor/storage-notify/r2';
import { getVisibleScope } from '@/lib/org-context';
import { formatAreaUnit } from '@/lib/format-area';
import { formatPrice } from '@/lib/format-price';
import { StatusBadge } from '../../../../_components/status-badge';
import type { ListingStatus } from '../../_components/listings-list';
import { APP_BADGE, APP_EYEBROW } from '@/components/app-chrome';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'nav' });
  return { title: t('companyListings') };
}

/**
 * Read-only company listing detail for managers/viewers.
 *
 * Identical guard to the company list: getVisibleScope must report canSeeAll
 * (manager/viewer of an active org) or we notFound(). The listing is read via
 * getListingForViewers, which only matches when the listing belongs to a member
 * of THIS caller's org — a cross-org id returns null and 404s. This surface
 * exposes NO edit / video-generation / photo-mutation controls: it is a pure
 * read view (no forms, no server actions, no mutations).
 */
export default async function CompanyListingDetailPage({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const t = await getTranslations({ locale, namespace: 'listings' });
  const tPublic = await getTranslations({ locale, namespace: 'publicListing' });

  const { scope, canSeeAll } = await getVisibleScope();
  if (!canSeeAll) notFound();

  const listing = await getListingForViewers(scope, id);
  if (!listing) notFound();

  // Owner display name (join users + agentProfile like team.ts).
  const [ownerRow] = await db
    .select({
      email: users.email,
      userName: users.name,
      displayName: agentProfile.displayName,
    })
    .from(users)
    .leftJoin(agentProfile, eq(agentProfile.userId, users.id))
    .where(eq(users.id, listing.userId));
  const ownerName =
    ownerRow?.displayName?.trim() ||
    ownerRow?.userName?.trim() ||
    ownerRow?.email ||
    '·';

  // Photos + video (read-only). Presign failures degrade to placeholders /
  // no-video rather than 500-ing the page.
  const [photoRows, video] = await Promise.all([
    db
      .select()
      .from(listingPhotos)
      .where(eq(listingPhotos.listingId, listing.id))
      .orderBy(asc(listingPhotos.orderIndex)),
    getReadyVideoForListing(listing.id),
  ]);

  const photos = await Promise.all(
    photoRows.map(async (p) => ({
      id: p.id,
      caption: p.caption,
      url: await publicDownload(p.touchedUpR2Key ?? p.r2Key, 3600).catch(
        () => null,
      ),
    })),
  );

  let videoUrl: string | null = null;
  if (video?.masterR2Key) {
    videoUrl = await publicDownload(video.masterR2Key, 3600).catch(() => null);
  }

  const headline =
    listingLabel(listing) ?? listing.slug;
  const priceLabel =
    listing.priceCents != null
      ? formatPrice(listing.priceCents, listing.currency, locale)
      : null;
  const statusLabel = t(`status.${listing.status}` as 'status.active');

  const stats: { label: string; value: string }[] = [];
  if (listing.beds != null)
    stats.push({ label: tPublic('beds'), value: String(listing.beds) });
  if (listing.baths != null)
    stats.push({ label: tPublic('baths'), value: String(listing.baths) });
  if (listing.m2 != null) {
    const [value = '', label = ''] = formatAreaUnit(
      listing.m2,
      getMarketProfile(listing.market).areaUnit,
      locale,
    ).split(' ');
    stats.push({ label, value });
  }
  if (listing.parkingSpots != null && listing.parkingSpots > 0)
    stats.push({
      label: tPublic('parking'),
      value: String(listing.parkingSpots),
    });

  return (
    <section>
      <Link
        href={`/${locale}/app/listings/company`}
        className="inline-flex min-h-9 items-center gap-1.5 text-xs font-medium text-neutral-400 transition-colors duration-150 ease-out hover:text-neutral-100"
      >
        <ArrowLeft size={14} aria-hidden="true" />
        {t('company.backLink')}
      </Link>

      <div className="mb-8 mt-5">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="font-display text-2xl font-semibold leading-tight tracking-tight text-neutral-50 sm:text-3xl">
            {headline}
          </h1>
          <StatusBadge
            status={listing.status as ListingStatus}
            label={statusLabel}
          />
          <span className={`${APP_BADGE} text-neutral-400`}>
            {t('company.readOnly')}
          </span>
        </div>
        <div className={`mt-1.5 ${APP_EYEBROW} text-neutral-400`}>
          {t('company.ownerColumn')}: {ownerName}
        </div>
      </div>

      {/* Video (read-only player). Streamable is embedded via its /e/<id> iframe
          form (same transform as the public VideoHero); an R2 master presigns to
          a direct <video>. */}
      {video?.streamableUrl ? (
        <div className="mb-8 aspect-video w-full max-w-[820px] overflow-hidden rounded-2xl border border-white/[0.08] bg-black">
          <iframe
            src={`https://streamable.com/e/${video.streamableUrl
              .replace(/.*streamable\.com\//, '')
              .replace(/\?.*/, '')}`}
            title={headline}
            allow="fullscreen"
            allowFullScreen
            className="h-full w-full"
            style={{ border: 'none' }}
          />
        </div>
      ) : videoUrl ? (
        <div className="mb-8">
          <video
            src={videoUrl}
            controls
            preload="metadata"
            poster={photos[0]?.url ?? undefined}
            className="aspect-video w-full max-w-[820px] rounded-2xl border border-white/[0.08] bg-black"
          />
        </div>
      ) : null}

      {/* Price + stats */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-y border-white/[0.08] py-5">
        {priceLabel && (
          <span className="font-mono text-xl font-medium tabular-nums tracking-tight text-sand-200">
            {priceLabel}
          </span>
        )}
        {stats.map((s) => (
          <span key={s.label} className="flex items-baseline gap-1.5">
            <span className="text-base font-semibold tabular-nums text-neutral-100">
              {s.value}
            </span>
            <span className={`${APP_EYEBROW} text-neutral-400`}>
              {s.label}
            </span>
          </span>
        ))}
      </div>

      {/* Description */}
      {listing.descriptionLong && (
        <section className="mt-8 max-w-[70ch]">
          <h2 className={`mb-3 ${APP_EYEBROW} text-sand-200`}>
            {t('company.description')}
          </h2>
          <p className="whitespace-pre-line text-sm leading-relaxed text-neutral-200 sm:text-base">
            {listing.descriptionLong}
          </p>
        </section>
      )}

      {/* Photo grid */}
      {photos.length > 0 && (
        <section className="mt-10">
          <h2 className={`mb-4 ${APP_EYEBROW} text-sand-200`}>
            {t('company.photos')}
          </h2>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {photos.map((p) =>
              p.url ? (
                // presigned R2 URL, not a static asset.
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={p.id}
                  src={p.url}
                  alt={p.caption ?? ''}
                  loading="lazy"
                  className="aspect-[4/3] w-full rounded-xl border border-white/[0.08] object-cover"
                />
              ) : null,
            )}
          </div>
        </section>
      )}
    </section>
  );
}

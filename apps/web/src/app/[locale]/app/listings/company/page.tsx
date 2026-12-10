import Link from 'next/link';
import { notFound } from 'next/navigation';
import { eq, inArray } from 'drizzle-orm';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { agentProfile, db, users } from '@reeltor/db';
import { getCoverPhotos, listListingsForUsers } from '@reeltor/listings';
import { publicDownload } from '@reeltor/storage-notify/r2';
import { getVisibleScope } from '@/lib/org-context';
import { formatPrice } from '@/lib/format-price';
import { StatusBadge } from '../../../_components/status-badge';
import type { ListingStatus } from '../_components/listings-list';
import { APP_EYEBROW } from '@/components/app-chrome';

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
 * Read-only roster of the whole team's listings for managers and viewers.
 *
 * Scope is the caller's immutable organization identity, resolved via
 * getVisibleScope (managers/viewers aggregate by orgId; agents/solo remain
 * actor-scoped).
 * Non manager/viewer callers hit notFound() before any query runs, so this
 * surface can never leak another org's inventory and never exposes a mutation.
 */
export default async function CompanyListingsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations({ locale, namespace: 'listings' });

  // Guard: only a manager/viewer of an active org may browse company listings.
  // getVisibleScope sets canSeeAll for those roles and returns the immutable
  // Team scope. Hard-404 agents/solo users so the
  // latter so the route is invisible + unprobeable for non-managers.
  const { scope, canSeeAll } = await getVisibleScope();
  if (!canSeeAll) notFound();

  const teamListings = await listListingsForUsers(scope);

  // Owner display name per member id (join users + agentProfile like team.ts).
  const ownerNameByUserId = new Map<string, string>();
  const assignedUserIds = [
    ...new Set(teamListings.map((listing) => listing.userId)),
  ];
  if (assignedUserIds.length > 0) {
    const ownerRows = await db
      .select({
        userId: users.id,
        email: users.email,
        userName: users.name,
        displayName: agentProfile.displayName,
      })
      .from(users)
      .leftJoin(agentProfile, eq(agentProfile.userId, users.id))
      .where(inArray(users.id, assignedUserIds));
    for (const r of ownerRows) {
      ownerNameByUserId.set(
        r.userId,
        r.displayName?.trim() || r.userName?.trim() || r.email,
      );
    }
  }

  // Cover thumbnails: one query for all listings, then presign each key. A
  // failed presign degrades to the placeholder, never 500s the roster.
  const coverUrlByListing = new Map<string, string>();
  if (teamListings.length > 0) {
    const coverKeys = await getCoverPhotos(
      teamListings.filter((l) => !l.isSample).map((l) => l.id),
    );
    const presigned = await Promise.all(
      Object.entries(coverKeys).map(
        async ([listingId, r2Key]) =>
          [
            listingId,
            await publicDownload(r2Key, 3600).catch(() => null),
          ] as const,
      ),
    );
    for (const [listingId, url] of presigned) {
      if (url) coverUrlByListing.set(listingId, url);
    }
  }

  const statusLabels: Record<ListingStatus, string> = {
    draft: t('status.draft'),
    active: t('status.active'),
    pending: t('status.pending'),
    sold: t('status.sold'),
    rented: t('status.rented'),
    held: t('status.held'),
  };

  const isEmpty = teamListings.length === 0;

  return (
    <section>
      <header>
        <h1 className="font-display text-[34px] font-semibold leading-[1.05] tracking-tighter text-neutral-50">
          {t('company.title')}
        </h1>
        <p className="mt-2 max-w-[64ch] text-[14px] leading-relaxed text-neutral-400">
          {t('company.subtitle')}
        </p>
        <p className="mt-3 inline-flex items-center rounded-full border border-white/10 bg-white/[0.03] px-3 py-1 font-mono text-[10px] uppercase tracking-[0.16em] text-neutral-400">
          {t('company.readOnly')}
        </p>
      </header>

      {isEmpty ? (
        <div className="mt-12 rounded-[28px] border border-white/[0.06] bg-white/[0.015] p-10">
          <p className="max-w-[60ch] text-[14.5px] leading-relaxed text-neutral-400">
            {t('company.empty')}
          </p>
        </div>
      ) : (
        <div className="mt-8">
          <p className={`mb-2 ${APP_EYEBROW} text-neutral-400`}>
            {t('count', { count: teamListings.length })}
          </p>
          <ul className="divide-y divide-white/[0.05]">
            {teamListings.map((listing) => (
              <li key={listing.id}>
                <Link
                  href={`/${locale}/app/listings/company/${listing.id}`}
                  className="-mx-1 flex min-w-0 items-center gap-3 rounded-lg px-1 py-4 transition hover:bg-white/[0.015]"
                >
                  <Thumbnail url={coverUrlByListing.get(listing.id) ?? null} />
                  <div className="flex min-w-0 flex-1 flex-col gap-2 sm:grid sm:grid-cols-[1fr_auto_auto_auto] sm:items-center sm:gap-6">
                    <div className="min-w-0">
                      <div className="truncate text-[15.5px] text-neutral-100">
                        {listing.addressPublicPart ?? listing.addressFull}
                      </div>
                      <div className={`mt-0.5 truncate ${APP_EYEBROW} text-neutral-400`}>
                        {t('company.ownerColumn')}:{' '}
                        {ownerNameByUserId.get(listing.userId) ?? '·'}
                      </div>
                    </div>
                    <StatusBadge
                      status={listing.status as ListingStatus}
                      label={statusLabels[listing.status as ListingStatus]}
                    />
                    <span className="ml-auto font-mono text-[13px] text-neutral-300 sm:ml-0">
                      {formatPrice(
                        listing.priceCents,
                        listing.currency,
                        locale,
                      )}
                    </span>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function Thumbnail({ url }: { url: string | null }) {
  if (!url) {
    return (
      <div
        aria-hidden="true"
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-white/[0.06] bg-white/[0.02] text-neutral-500"
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          aria-hidden="true"
        >
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <circle cx="8.5" cy="8.5" r="1.5" />
          <path d="m21 15-5-5L5 21" />
        </svg>
      </div>
    );
  }
  return (
    // presigned R2 URL, not a static asset; a 44px thumbnail doesn't warrant
    // next/image remote config.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={url}
      alt=""
      loading="lazy"
      width={44}
      height={44}
      className="h-11 w-11 shrink-0 rounded-lg border border-white/[0.06] object-cover"
    />
  );
}

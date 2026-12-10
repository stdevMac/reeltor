import Link from 'next/link';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { ensureUserCached as ensureUser } from '@/lib/ensure-user';
import {
  actorRecordPredicate,
  db,
  resolveWorkspaceScope,
  videos,
} from '@reeltor/db';
import {
  getCoverPhotos,
  isPublicListingVisible,
  listListingsForAgent,
} from '@reeltor/listings';
import { publicDownload } from '@reeltor/storage-notify/r2';
import { publicListingUrlAbsolute } from '@/lib/public-url';
import { loadSamplePreview } from '@/lib/sample-preview';
import {
  ListingsList,
  type ListingsListRow,
  type ListingStatus,
} from './_components/listings-list';
import { EmptyListings } from './_components/empty-listings';
import { SUPPORTED_IMPORT_PORTALS_DISPLAY } from '@/lib/supported-portals';
import { APP_EYEBROW } from '@/components/app-chrome';
import { getInstanceConfig } from '@/lib/instance-config';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'nav' });
  return { title: t('listings') };
}


export default async function ListingsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const [t, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'listings' }),
    getInstanceConfig().catch(() => null),
  ]);
  const brand = instance?.productName || 'Realtor';
  const user = await ensureUser();
  const [scope, userListings, samplePreview] = await Promise.all([
    resolveWorkspaceScope(user.id),
    listListingsForAgent(user.id),
    loadSamplePreview(user.id, locale),
  ]);

  // Load the latest video status per listing so the table can show a
  // status dot without a full join in listListingsForAgent.
  const videoMap = new Map<string, { id: string; status: string }>();
  const coverUrlMap = new Map<string, string>();
  if (userListings.length > 0) {
    const listingIds = userListings.map((l) => l.id);
    const [latestVideos, coverKeys] = await Promise.all([
      db
        .selectDistinctOn([videos.listingId], {
          id: videos.id,
          listingId: videos.listingId,
          status: videos.status,
        })
        .from(videos)
        .where(
          and(
            actorRecordPredicate(scope, videos),
            inArray(videos.listingId, listingIds),
          ),
        )
        .orderBy(videos.listingId, desc(videos.createdAt)),
      getCoverPhotos(userListings.filter((l) => !l.isSample).map((l) => l.id)),
    ]);
    for (const v of latestVideos) {
      if (v.listingId) {
        videoMap.set(v.listingId, { id: v.id, status: v.status });
      }
    }
    const presigned = await Promise.all(
      Object.entries(coverKeys).map(
        async ([listingId, r2Key]) =>
          // A thumbnail is decorative — a failed presign must degrade to the
          // placeholder, never 500 the whole index. Matches leads pages.
          [listingId, await publicDownload(r2Key, 3600).catch(() => null)] as const,
      ),
    );
    for (const [listingId, url] of presigned) {
      if (url) coverUrlMap.set(listingId, url);
    }
  }

  const rows = userListings;

  // UX-REVIEW-2026-05-23 M2: when the user has zero listings, the page
  // header should reflect the empty state ("No listings yet") rather
  // than the generic "Listings" title. The full welcome / onboarding
  // checklist lives on `/app` only — duplicating it here muddled the
  // page identity (H1 said "Listings" but the body was an onboarding
  // flow). Now this page is unambiguously about the listing collection.
  const isEmpty = rows.length === 0;

  return (
    <section>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-[34px] font-semibold leading-[1.05] tracking-tighter text-neutral-50">
            {isEmpty ? t('emptyTitle') : t('title')}
          </h1>
          {!isEmpty && (
            <p className={`mt-2 ${APP_EYEBROW} text-neutral-400`}>
              {t('count', { count: rows.length })}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/${locale}/app/listings/import/bulk`}
            className="inline-flex items-center gap-1.5 rounded-full border border-neutral-800 px-4 py-2 text-[13.5px] font-medium text-neutral-300 transition hover:border-neutral-700 hover:text-neutral-100"
          >
            {t('bulkImportAction')}
          </Link>
          <Link
            href={`/${locale}/app/listings/new`}
            className="inline-flex items-center gap-1.5 rounded-full bg-sand-200 px-4 py-2 text-[13.5px] font-medium text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.5)] transition active:scale-[0.98] hover:bg-sand-100"
          >
            + {t('newAction')}
          </Link>
        </div>
      </header>

      {isEmpty ? (
        <EmptyListings
          locale={locale}
          body={t('emptyBody', { brand })}
          manualCta={t('emptyManualCta')}
          pasteLabels={{
            title: t('emptyPasteTitle'),
            description: t('emptyPasteDescription', {
              portals: SUPPORTED_IMPORT_PORTALS_DISPLAY,
            }),
            placeholder: t('import.placeholder'),
            submit: t('import.submit'),
            submitting: t('import.submitting'),
            errors: {
              unsupportedSource: t('import.error.unsupportedSource', {
                portals: SUPPORTED_IMPORT_PORTALS_DISPLAY,
              }),
              network: t('import.error.network'),
              failed: t('import.error.failed'),
              empty: t('import.error.empty'),
              limitExceeded: t('import.error.limitExceeded'),
              upgradeCta: t('import.error.upgradeCta'),
              viewerReadOnly: t('import.error.viewerReadOnly'),
            },
          }}
        />
      ) : (
        <ListingsList
          rows={rows.map(
            (l): ListingsListRow => ({
              id: l.id,
              slug: l.slug,
              status: l.status as ListingStatus,
              addressFull: l.addressFull,
              addressPublicPart: l.addressPublicPart,
              priceCents: l.priceCents,
              currency: l.currency,
              createdAt: l.createdAt.toISOString(),
              // Track 06 — drives the Sample badge + sort-to-bottom.
              isSample: l.isSample,
              video: videoMap.get(l.id) ?? null,
              thumbnailUrl: l.isSample && samplePreview?.id === l.id
                ? samplePreview.coverUrl
                : coverUrlMap.get(l.id) ?? null,
              // Only explicitly published public-visible listings have a live
              // page; a copy-link for a draft/unpublished row would 404.
              publicUrl:
                isPublicListingVisible(l) && l.publicSlug
                  ? publicListingUrlAbsolute(l.publicSlug, locale)
                  : null,
            }),
          )}
          locale={locale}
          hrefPrefix={`/${locale}/app/listings`}
          labels={{
            statusAll: t('filterStatusAll'),
            searchLabel: t('filterSearchLabel'),
            searchPlaceholder: t('filterSearchPlaceholder'),
            filterEmpty: t('filterEmpty'),
            filterClear: t('filterClear'),
            filterToggle: t('filterLabel'),
            sortLabel: t('sortLabel'),
            sortNewest: t('sortNewest'),
            sortPriceAsc: t('sortPriceAsc'),
            sortPriceDesc: t('sortPriceDesc'),
            statuses: {
              draft: t('status.draft'),
              active: t('status.active'),
              pending: t('status.pending'),
              sold: t('status.sold'),
              rented: t('status.rented'),
              held: t('status.held'),
            },
            sampleBadge: t('sampleBadge'),
            samplePreview: t('samplePreview'),
            aiNotReadyBadge: t('aiNotReadyBadge'),
            filterLabel: t('filterLabel'),
            statusLabel: t('statusLabel'),
            videoReady: t('videoReady'),
            videoGenerating: t('videoGenerating'),
            videoFailed: t('videoFailed'),
            copyLink: t('copyLink'),
            copied: t('copied'),
            postCta: t('postCtaShort'),
            needsVideo: t('needsVideo'),
            showingCount: t('showingCount'),
          }}
        />
      )}
    </section>
  );
}



import { videoLabel, videoShareAddress } from '@/lib/video-label';
import { eq, desc, and, or, count } from 'drizzle-orm';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { ensureUserCached as ensureUser } from '@/lib/ensure-user';
import {
  aggregateRecordPredicate,
  agentProfile,
  db,
  listings,
  videos,
  resolveWorkspaceScope,
} from '@reeltor/db';
import Link from 'next/link';
import { CircleNotch, FilmSlate, Warning } from '@phosphor-icons/react/dist/ssr';
import type { ListingMeta } from '@reeltor/media/types';
import {
  APP_BADGE,
  APP_BTN_SECONDARY,
  APP_CARD,
} from '@/components/app-chrome';
import { env } from '@/env';
import { publicDownload } from '@reeltor/storage-notify/r2';
import { getCoverPhotos, isPublicListingVisible } from '@reeltor/listings';
import { ShareVideoActions } from '../_components/share-video-actions';
import { buildWhatsAppShareText } from '../_components/share-text';
import { StatusBadge } from '@/app/[locale]/_components/status-badge';
import { formatLocalDate } from '@/lib/day-range';
import { videoRetryHref, videosEmptyCtaHref } from './empty-cta';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'nav' });
  return { title: t('videos') };
}


type StatusFilter = 'all' | 'ready' | 'generating' | 'failed';

function isStatusFilter(v: unknown): v is StatusFilter {
  return v === 'all' || v === 'ready' || v === 'generating' || v === 'failed';
}

export default async function VideosPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ status?: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const sp = await searchParams;
  // Default view is "Listos" (ready) — the finished, shareable videos are what
  // an agent comes here for. Failed/generating are one click away with counts.
  const requestedStatus: StatusFilter | null = isStatusFilter(sp.status)
    ? sp.status
    : null;

  const user = await ensureUser();
  const scope = await resolveWorkspaceScope(user.id);
  const visibleVideos = aggregateRecordPredicate(scope, videos);
  const [t, tVideo, tShare, profileRows, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'videoGallery' }),
    getTranslations({ locale, namespace: 'video' }),
    getTranslations({ locale, namespace: 'share' }),
    db
      .select({ timezone: agentProfile.timezone })
      .from(agentProfile)
      .where(eq(agentProfile.userId, user.id))
      .limit(1),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const isLocalSlideshow = instance.capabilities.videoEngine === 'slideshow';
  const timeZone = profileRows[0]?.timezone || 'UTC';
  // Localize the raw vibe value ("cinematic"/"warm"/"modern") instead of
  // leaking the English enum into the es-AR/pt-BR UI (R13).
  const vibeLabel = (vibe: string | null): string => {
    switch (vibe) {
      case 'cinematic':
        return tVideo('vibeCinematic');
      case 'warm':
        return tVideo('vibeWarm');
      case 'modern':
        return tVideo('vibeModern');
      default:
        return vibe ?? '';
    }
  };

  // Per-status counts first so the default tab can land on Generating
  // when the first clip is still rendering.
  const statusRows = await db
    .select({ status: videos.status, n: count() })
    .from(videos)
    .where(visibleVideos)
    .groupBy(videos.status);

  const counts = { all: 0, ready: 0, generating: 0, failed: 0 };
  for (const row of statusRows) {
    const n = Number(row.n);
    counts.all += n;
    if (row.status === 'ready') counts.ready += n;
    else if (row.status === 'failed') counts.failed += n;
    else if (row.status === 'queued' || row.status === 'processing')
      counts.generating += n;
  }

  const statusFilter: StatusFilter =
    requestedStatus ??
    (counts.ready === 0 && counts.generating > 0 ? 'generating' : 'ready');

  const dbStatusFilter =
    statusFilter === 'all'
      ? visibleVideos
      : statusFilter === 'generating'
        ? and(
            visibleVideos,
            or(eq(videos.status, 'queued'), eq(videos.status, 'processing')),
          )
        : and(visibleVideos, eq(videos.status, statusFilter));

  // Videos created outside the listing flow (seeded demo clips, webhook/API
  // rows) carry no address in `listingMeta`; the linked listing still knows
  // it, so join it rather than rendering a wall of "Untitled".
  const filteredRows = await db
    .select({
      video: videos,
      listing: listings,
    })
    .from(videos)
    .leftJoin(listings, eq(listings.id, videos.listingId))
    .where(dbStatusFilter)
    .orderBy(desc(videos.createdAt));
  const filteredVideos = filteredRows.map((row) => ({
    ...row.video,
    listing: row.listing,
  }));

  // Cover photo per listing doubles as the card poster: it paints immediately
  // (a <video preload="metadata"> only shows a frame once the container has
  // been fetched) and gives generating/held clips a real picture instead of
  // an empty tile. A failed presign just falls back to the bare slot.
  const listingIds = [
    ...new Set(
      filteredVideos.flatMap((v) => (v.listingId ? [v.listingId] : [])),
    ),
  ];
  const coverUrlByListing = new Map<string, string>();
  if (listingIds.length > 0) {
    const coverKeys = await getCoverPhotos(listingIds).catch(
      () => ({}) as Record<string, string>,
    );
    await Promise.all(
      Object.entries(coverKeys).map(async ([listingId, key]) => {
        const url = await publicDownload(key, 3600).catch(() => null);
        if (url) coverUrlByListing.set(listingId, url);
      }),
    );
  }

  // "EN · ES · PT" chips tell three renders of the same listing apart.
  const languageNames = (() => {
    try {
      return new Intl.DisplayNames([locale], { type: 'language' });
    } catch {
      return null;
    }
  })();
  const languageName = (code: string): string =>
    languageNames?.of(code) ?? code.toUpperCase();

  const posterUrlMap = new Map<string, string>();
  const posterKeyFor = (v: (typeof filteredVideos)[number]): string | null =>
    v.outputMasterR2Key ?? null;
  const readyWithKey = filteredVideos.filter(
    (v) => v.status === 'ready' && posterKeyFor(v),
  );
  if (readyWithKey.length > 0) {
    const presigned = await Promise.all(
      readyWithKey.map(async (v) => {
        const key = posterKeyFor(v)!;
        const url = await publicDownload(key, 3600).catch(() => null);
        return [v.id, url] as const;
      }),
    );
    for (const [id, url] of presigned) {
      if (url) posterUrlMap.set(id, url);
    }
  }

  if (counts.all === 0) {
    // Agents with real inventory should open that listing's video tab, not
    // get pushed to create a duplicate listing. Sample-only accounts still
    // count as empty (same as the dashboard hasListings gate).
    const [recentListing] = await db
      .select({ id: listings.id })
      .from(listings)
      .where(
        and(
          aggregateRecordPredicate(scope, listings),
          eq(listings.isSample, false),
        ),
      )
      .orderBy(desc(listings.updatedAt))
      .limit(1);
    const recentListingId = recentListing?.id ?? null;
    const emptyCtaHref = videosEmptyCtaHref(locale, recentListingId);
    const emptyCtaLabel = recentListingId
      ? t('generateFromListing')
      : t('createFirst');
    const emptyBody = recentListingId
      ? t('emptyBodyHasListings')
      : t('emptyBody');
    return (
      <div>
        <div className="mb-6 flex flex-wrap items-center gap-3">
          <h1 className="font-display text-3xl font-semibold tracking-tight text-neutral-50">
            {t('title')}
          </h1>
          {isLocalSlideshow && (
            <span className={`${APP_BADGE} border-emerald-400/30 bg-emerald-400/10 text-emerald-200`}>
              {t('localSlideshowBadge')}
            </span>
          )}
        </div>
        <div className="mx-auto mt-16 max-w-md">
          <div className={`${APP_CARD} p-8 text-center`}>
            <FilmSlate
              size={28}
              weight="regular"
              aria-hidden="true"
              className="mx-auto text-sand-200/80"
            />
            <h2 className="mt-4 font-display text-xl font-semibold leading-tight tracking-tight text-neutral-50">
              {t('emptyTitle')}
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-neutral-400">
              {emptyBody}
            </p>
            <Link
              href={emptyCtaHref}
              className={`${APP_BTN_SECONDARY} mt-6 min-h-11 border-sand-300/40 bg-sand-300/[0.08] text-sand-100 hover:border-sand-300/60 hover:bg-sand-300/[0.14]`}
            >
              {emptyCtaLabel}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // "ready" is the default view, so its pill owns the clean param-less URL;
  // everything else carries an explicit ?status=.
  const filterHref = (s: StatusFilter) =>
    s === 'ready'
      ? `/${locale}/app/videos`
      : `/${locale}/app/videos?status=${s}`;

  const filterLabels: {
    value: StatusFilter;
    label: string;
    count: number;
  }[] = [
    { value: 'ready', label: t('filterReady'), count: counts.ready },
    { value: 'generating', label: t('filterGenerating'), count: counts.generating },
    { value: 'failed', label: t('filterFailed'), count: counts.failed },
    { value: 'all', label: t('filterAll'), count: counts.all },
  ];

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <h1 className="font-display text-3xl font-semibold tracking-tight text-neutral-50">
          {t('title')}
        </h1>
        {isLocalSlideshow && (
          <span className={`${APP_BADGE} border-emerald-400/30 bg-emerald-400/10 text-emerald-200`}>
            {t('localSlideshowBadge')}
          </span>
        )}
      </div>

      {/* Status filter pills. "Fallidos" gets a distinct red treatment when
          there's anything to look at, so it reads as a clear "something needs
          attention" entry rather than just another neutral chip. */}
      <div className="mb-8 flex flex-wrap gap-2">
        {filterLabels.map(({ value, label, count: n }) => {
          const active = statusFilter === value;
          const isFailed = value === 'failed';
          const cls = isFailed
            ? active
              ? 'border-red-500/50 bg-red-500/[0.12] text-red-200'
              : n > 0
                ? 'border-red-500/30 bg-red-500/[0.06] text-red-300/90 hover:border-red-500/50 hover:text-red-200'
                : 'border-white/[0.08] bg-surface-elevated text-neutral-400 hover:border-white/[0.16] hover:text-neutral-200'
            : active
              ? 'border-sand-300/50 bg-sand-300/[0.12] text-sand-100'
              : 'border-white/[0.08] bg-surface-elevated text-neutral-400 hover:border-white/[0.16] hover:text-neutral-200';
          return (
            <Link
              key={value}
              href={filterHref(value)}
              className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-3.5 py-1.5 text-xs font-medium transition-colors duration-150 ease-out ${cls}`}
            >
              <span>{label}</span>
              {(n > 0 || value === 'all') && (
                <span className="tabular-nums opacity-80">{n}</span>
              )}
            </Link>
          );
        })}
      </div>

      {filteredVideos.length === 0 ? (
        <div className="mx-auto mt-12 max-w-md">
          <div className={`${APP_CARD} p-8 text-center`}>
            <p className="text-sm leading-relaxed text-neutral-400">
              {t('emptyFilter')}
            </p>
            <Link
              href={`/${locale}/app/videos?status=all`}
              className={`${APP_BTN_SECONDARY} mt-5`}
            >
              {t('emptyFilterCta')}
            </Link>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filteredVideos.map((v) => {
            const meta = v.listingMeta as unknown as ListingMeta | null;
            const isGenerating = v.status === 'queued' || v.status === 'processing';
            const isFailed = v.status === 'failed';
            const publicUrl =
              v.status === 'ready' &&
              v.publicSlug &&
              // The video page is only open while the listing is public.
              v.listing &&
              isPublicListingVisible(v.listing)
                ? `${env.APP_URL}/${locale}/v/${v.publicSlug}`
                : null;
            const label = videoLabel(meta?.address, v.listing);
            const shareAddress = videoShareAddress(meta?.address, v.listing, locale);
            const posterUrl = posterUrlMap.get(v.id) ?? null;
            const coverUrl = v.listingId
              ? (coverUrlByListing.get(v.listingId) ?? null)
              : null;
            const language = v.language ?? null;

            return (
              <div
                key={v.id}
                className="flex flex-col rounded-2xl border border-white/[0.08] bg-surface transition-colors duration-150 ease-out hover:border-white/[0.16] hover:bg-surface-elevated"
              >
                <Link
                  href={`/${locale}/app/videos/${v.id}`}
                  className="group flex-1 p-4"
                >
                  <div className="mb-3 flex items-center justify-between">
                    <StatusBadge
                      tone={isFailed ? 'danger' : isGenerating ? 'progress' : 'success'}
                      label={
                        v.status === 'ready'
                          ? t('statusReady')
                          : v.status === 'failed'
                            ? t('statusFailed')
                            : t('statusGenerating')
                      }
                    />
                    <span className="flex items-center gap-1.5 text-xs text-neutral-400">
                      {language && (
                        <span
                          aria-label={`${tVideo('languageLabel')}: ${languageName(language)}`}
                          title={languageName(language)}
                          className="rounded-md border border-white/[0.10] bg-surface-elevated px-1.5 py-0.5 font-mono text-xs uppercase text-neutral-300"
                        >
                          {language}
                        </span>
                      )}
                      <span>{vibeLabel(v.vibe)}</span>
                    </span>
                  </div>

                  {/* Thumbnail / poster slot — matches the skeleton's aspect-video */}
                  <div className="relative mb-3 aspect-video w-full overflow-hidden rounded-xl bg-surface-elevated">
                    {v.status === 'ready' && posterUrl ? (
                      // muted + preload=metadata extracts the first frame as poster
                      // without downloading the full video. No controls, no autoplay.
                      // eslint-disable-next-line jsx-a11y/media-has-caption
                      <video
                        src={posterUrl}
                        poster={coverUrl ?? undefined}
                        preload="metadata"
                        muted
                        playsInline
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <>
                        {coverUrl && (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={coverUrl}
                            alt=""
                            loading="lazy"
                            className={
                              'absolute inset-0 h-full w-full object-cover ' +
                              (isFailed ? 'opacity-25 grayscale' : 'opacity-40')
                            }
                          />
                        )}
                        {isFailed ? (
                          <div
                            role="img"
                            aria-label={t('failedSlotAria')}
                            className="relative flex h-full flex-col items-center justify-center gap-2 p-3 text-center"
                          >
                            <Warning
                              size={24}
                              weight="fill"
                              aria-hidden="true"
                              className="text-rose-300"
                            />
                            <p className="text-xs text-neutral-300">
                              {t('statusFailed')}
                            </p>
                          </div>
                        ) : isGenerating ? (
                          <div className="relative flex h-full flex-col items-center justify-center gap-2">
                            <CircleNotch
                              size={20}
                              weight="bold"
                              aria-hidden="true"
                              className="animate-spin text-sand-200 motion-reduce:animate-none"
                            />
                            <p className="text-xs text-neutral-200">
                              {t('generating')}
                            </p>
                          </div>
                        ) : (
                          // ready but no R2 key yet (e.g. Streamable-only video)
                          <div
                            role="img"
                            aria-label={t('placeholderSlotAria')}
                            className="relative flex h-full items-center justify-center"
                          >
                            {!coverUrl && (
                              <FilmSlate
                                size={24}
                                weight="regular"
                                aria-hidden="true"
                                className="text-neutral-500"
                              />
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </div>

                  <p className="truncate font-medium text-neutral-100">
                    {label || t('untitled')}
                  </p>
                  <p className="mt-1 text-xs tabular-nums text-neutral-400">
                    {formatLocalDate(locale, timeZone, new Date(v.createdAt))}
                  </p>
                </Link>

                {/* Failed: always offer a recovery path. Listing-linked videos
                    retry from the listing; videos created without a listing
                    (e.g. via the API/webhook) would otherwise dead-end, so they
                    route to listings to start a fresh one. */}
                {isFailed && (
                  <div className="border-t border-white/[0.06] px-4 py-2.5">
                    <Link
                      href={videoRetryHref(locale, v.listingId)}
                      className="inline-flex min-h-11 items-center text-xs font-medium text-sand-300 transition-colors duration-150 ease-out hover:text-sand-100"
                    >
                      {v.listingId ? t('retry') : t('retryNoListing')}
                    </Link>
                  </div>
                )}

                {/* Ready: share actions */}
                {publicUrl && (
                  <div className="border-t border-white/[0.06] px-4 py-2.5">
                    <ShareVideoActions
                      publicUrl={publicUrl}
                      waText={buildWhatsAppShareText({
                        address: shareAddress,
                        url: publicUrl,
                      })}
                      labels={{
                        copy: tShare('copy'),
                        copied: tShare('copied'),
                        whatsapp: tShare('whatsapp'),
                      }}
                      size="sm"
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

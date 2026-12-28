import { videoLabel, videoShareAddress } from '@/lib/video-label';
import { eq, desc, and, sql } from 'drizzle-orm';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { isUuid } from '@/lib/uuid';
import Link from 'next/link';
import { CaretLeft } from '@phosphor-icons/react/dist/ssr';
import { ensureUserCached as ensureUser } from '@/lib/ensure-user';
import {
  aggregateRecordPredicate,
  agentProfile,
  db,
  listings,
  videos,
  jobSteps,
  resolveWorkspaceScope,
} from '@reeltor/db';
import { isPublicListingVisible } from '@reeltor/listings';
import { ProgressTracker } from './_components/progress-tracker';
import { VideoResult } from './_components/video-result';
import { VideoReveal } from './_components/video-reveal';
import type { ListingMeta } from '@reeltor/media/types';
import { getInstanceConfig } from '@/lib/instance-config';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string; locale: string }>;
}) {
  const { id, locale } = await params;
  const t = await getTranslations({ locale, namespace: 'nav' });
  if (!isUuid(id)) return { title: t('videos') };
  // Tab title carries the property so a row of open video tabs stays
  // tellable apart. Scope-checked: a foreign id just gets the generic title.
  const user = await ensureUser().catch(() => null);
  if (!user) return { title: t('videos') };
  const scope = await resolveWorkspaceScope(user.id);
  const [row] = await db
    .select({
      metaAddress: sql<string | null>`${videos.listingMeta}->>'address'`,
      listing: listings,
    })
    .from(videos)
    .leftJoin(listings, eq(listings.id, videos.listingId))
    .where(and(eq(videos.id, id), aggregateRecordPredicate(scope, videos)))
    .limit(1);
  const label = row ? videoLabel(row.metaAddress, row.listing) : '';
  return { title: label ? `${label} · ${t('videos')}` : t('videos') };
}


export default async function VideoDetailPage({
  params,
}: {
  params: Promise<{ id: string; locale: string }>;
}) {
  const { id, locale } = await params;
  setRequestLocale(locale);
  if (!isUuid(id)) notFound();
  const user = await ensureUser();
  const scope = await resolveWorkspaceScope(user.id);
  const visibleVideos = aggregateRecordPredicate(scope, videos);
  const tProgress = await getTranslations({
    locale,
    namespace: 'videoProgress',
  });
  const instance = await getInstanceConfig().catch(() => null);
  const brand = instance?.productName || 'Realtor';
  const tResult = await getTranslations({ locale, namespace: 'videoResult' });
  const tReveal = await getTranslations({
    locale,
    namespace: 'celebrations.videoReady',
  });
  const tVideoError = await getTranslations({
    locale,
    namespace: 'videoError',
  });
  const tCommon = await getTranslations({ locale, namespace: 'common' });
  const tVideo = await getTranslations({ locale, namespace: 'video' });
  const tGallery = await getTranslations({ locale, namespace: 'videoGallery' });

  // Localize the raw vibe enum ("cinematic"/"warm"/"modern") so the
  // version-history chips don't leak the English value into es-AR/pt-BR.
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

  const [videoRows, profileRows] = await Promise.all([
    db
      .select({
        video: videos,
        listing: listings,
      })
      .from(videos)
      .leftJoin(listings, eq(listings.id, videos.listingId))
      .where(and(eq(videos.id, id), visibleVideos)),
    db
      .select({ timezone: agentProfile.timezone })
      .from(agentProfile)
      .where(eq(agentProfile.userId, user.id))
      .limit(1),
  ]);
  const row = videoRows[0];
  const timeZone = profileRows[0]?.timezone || 'UTC';

  if (!row) notFound();
  const video = row.video;
  const steps = await db
    .select()
    .from(jobSteps)
    .where(eq(jobSteps.videoId, id))
    .orderBy(jobSteps.id);

  // Version history (all videos for same listing)
  const versionHistory = video.listingId
    ? await db
        .select({
          id: videos.id,
          vibe: videos.vibe,
          createdAt: videos.createdAt,
          status: videos.status,
        })
        .from(videos)
        .where(and(eq(videos.listingId, video.listingId), visibleVideos))
        .orderBy(desc(videos.createdAt))
    : [];

  // The video page is only open while the listing is public.
  const publicSlug =
    row.listing && isPublicListingVisible(row.listing) ? video.publicSlug : null;
  const meta = video.listingMeta as unknown as ListingMeta | null;
  const label = videoLabel(meta?.address, row.listing);
  const shareAddress = videoShareAddress(meta?.address, row.listing, locale);
  // The celebration headline belongs to the reveal overlay; the page heading
  // is the property, or a neutral fallback when even the listing is gone.
  const videoHeading = label || tGallery('untitled');

  // Back link — present in every state (processing, ready, failed) so a user
  // is never stranded on the video page. When the source listing is gone
  // (listingId null), fall back to the videos gallery instead of vanishing.
  const backLink = (
    <Link
      href={
        video.listingId
          ? `/${locale}/app/listings/${video.listingId}`
          : `/${locale}/app/videos`
      }
      className="mb-4 inline-flex min-h-9 items-center gap-1.5 text-xs font-medium text-neutral-400 transition-colors duration-150 ease-out hover:text-neutral-100"
    >
      <CaretLeft size={13} weight="bold" aria-hidden="true" />
      {(video.listingId && label) || tCommon('back')}
    </Link>
  );

  if (video.status === 'ready') {
    return (
      <>
        {backLink}
        <div className="mx-auto max-w-2xl pt-2">
          <h1 className="font-display text-2xl font-semibold leading-tight tracking-tight text-neutral-50">
            {videoHeading}
          </h1>
        </div>
        <VideoReveal
          videoId={video.id}
          status={video.status}
          completedAt={video.completedAt?.toISOString() ?? null}
          address={shareAddress}
          publicSlug={publicSlug}
          locale={locale}
          labels={{
            eyebrow: tReveal('eyebrow'),
            title: tReveal('title'),
            shareWhatsApp: tReveal('shareWhatsApp'),
            // Pass the ICU placeholders through as literals — next-intl would
            // otherwise try (and fail) to interpolate them here. The real
            // substitution happens client-side in buildWhatsAppShare(). Same
            // trick the sibling videoResult uses for `viewCount`.
            shareMessage: tReveal('shareMessage', {
              address: '{address}',
              url: '{url}',
            }),
            copyLink: tReveal('copyLink'),
            copied: tReveal('copied'),
            viewReel: tReveal('viewReel'),
            saveVertical: tReveal('saveVertical'),
            close: tReveal('close'),
          }}
        />
        <VideoResult
          videoId={video.id}
          publicSlug={publicSlug}
          listingId={video.listingId}
          address={shareAddress}
          showHeading={false}
          timeZone={timeZone}
          versionHistory={versionHistory.map((v) => ({
            id: v.id,
            vibe: v.vibe,
            vibeLabel: vibeLabel(v.vibe),
            createdAt: v.createdAt.toISOString(),
            isCurrent: v.id === video.id,
          }))}
          labels={{
            download: tResult('download'),
            copyLink: tResult('copyLink'),
            copied: tResult('copied'),
            shareWhatsApp: tResult('shareWhatsApp'),
            shareEmail: tResult('shareEmail'),
            viewPublicPage: tResult('viewPublicPage'),
            viewCount: tResult('viewCount', { count: '{count}' }),
            regenerateTitle: tResult('regenerateTitle'),
            regenerateButton: tResult('regenerateButton'),
            versionHistory: tResult('versionHistory'),
            currentVersion: tResult('currentVersion'),
            aspect16x9: tResult('aspect16x9'),
            aspect9x16: tResult('aspect9x16'),
            aspect1x1: tResult('aspect1x1'),
          }}
        />
      </>
    );
  }

  // Processing or queued or failed
  return (
    <>
      {backLink}
      <ProgressTracker
      videoId={video.id}
      address={label}
      initialStatus={video.status}
      initialSteps={steps.map((s) => ({
        step: s.step,
        status: s.status,
        startedAt: s.startedAt?.toISOString() ?? null,
        completedAt: s.completedAt?.toISOString() ?? null,
        error: s.error,
      }))}
      error={video.error}
      errorDisplay={video.errorDisplay}
      errorMessages={{
        capacity: tVideoError('capacity'),
        upload: tVideoError('upload'),
        assemble: tVideoError('assemble'),
        timeout: tVideoError('timeout'),
        unknown: tVideoError('unknown'),
      }}
      labels={{
        title: tProgress('title'),
        ingestRunning: tProgress('ingestRunning'),
        ingestDone: tProgress('ingestDone'),
        clipsRunning: tProgress('clipsRunning'),
        clipsDone: tProgress('clipsDone'),
        voiceoverRunning: tProgress('voiceoverRunning'),
        voiceoverDone: tProgress('voiceoverDone'),
        overlayRunning: tProgress('overlayRunning'),
        overlayDone: tProgress('overlayDone'),
        closingRunning: tProgress('closingRunning'),
        closingDone: tProgress('closingDone'),
        assembleRunning: tProgress('assembleRunning'),
        assembleDone: tProgress('assembleDone'),
        uploadRunning: tProgress('uploadRunning'),
        uploadDone: tProgress('uploadDone'),
        canClose: tProgress(
          instance?.authProviders.email ? 'canClose' : 'canCloseNoEmail',
        ),
        estimatedRemaining: tProgress('estimatedRemaining', { minutes: '{minutes}' }),
        statusUnavailable: tProgress('statusUnavailable'),
        refresh: tProgress('refresh'),
        failedAtStep: tProgress('failedAtStep', { step: '{step}' }),
        failed: tProgress('failed'),
        retry: tProgress('retry'),
        retryFree: tProgress('retryFree'),
        refunded: tProgress('refunded'),
        tryAgain: tProgress('tryAgain'),
        firstVideoTitle: tProgress('firstVideoTitle', { brand }),
        firstVideoSubtitle: tProgress('firstVideoSubtitle'),
      }}
      />
    </>
  );
}

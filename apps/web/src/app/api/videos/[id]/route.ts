import { NextResponse } from 'next/server';
import { and, asc, eq, sql } from 'drizzle-orm';
import {
  aggregateRecordPredicate,
  db,
  listings,
  videos,
  jobSteps,
  videoEvents,
  resolveWorkspaceScope,
} from '@reeltor/db';
import { isPublicListingVisible } from '@reeltor/listings';
import { withAuth } from '@/lib/api';
import { publicDownload } from '@reeltor/storage-notify/r2';
import { toPublicJobSteps, toPublicVideoPoll } from '@/lib/video-api-payload';

export const runtime = 'nodejs';

export const GET = withAuth(async (
  user,
  _req,
  ctx: { params: Promise<{ id: string }> },
) => {
  const { id } = await ctx.params;
  const scope = await resolveWorkspaceScope(user.id);
  // Column allowlist: never load hold-settlement secrets, upload paths,
  // frozen listing snapshots, or retry tokens into this handler. JSON
  // allowlisting (toPublicVideoPoll) is the last line of defense, not the first.
  const [v] = await db
    .select({
      id: videos.id,
      status: videos.status,
      error: videos.error,
      errorDisplay: videos.errorDisplay,
      outputMasterR2Key: videos.outputMasterR2Key,
      outputPortraitR2Key: videos.outputPortraitR2Key,
      r2Key9x16: videos.r2Key9x16,
      r2Key1x1: videos.r2Key1x1,
      r2KeyWhatsapp: videos.r2KeyWhatsapp,
      r2Key16x9Unbranded: videos.r2Key16x9Unbranded,
      whatsappCutBytes: videos.whatsappCutBytes,
      publicSlug: videos.publicSlug,
      listingId: videos.listingId,
      listing: {
        isSample: listings.isSample,
        isDemo: listings.isDemo,
        status: listings.status,
        isPublished: listings.isPublished,
      },
    })
    .from(videos)
    .leftJoin(listings, eq(listings.id, videos.listingId))
    .where(and(eq(videos.id, id), aggregateRecordPredicate(scope, videos)));
  if (!v) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const steps = await db
    .select({
      step: jobSteps.step,
      status: jobSteps.status,
      startedAt: jobSteps.startedAt,
      completedAt: jobSteps.completedAt,
      error: jobSteps.error,
    })
    .from(jobSteps)
    .where(eq(jobSteps.videoId, id))
    .orderBy(asc(jobSteps.id));

  const [countRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(videoEvents)
    .where(and(eq(videoEvents.videoId, v.id), eq(videoEvents.event, 'page_view')));

  const requiresAcceptance = false;

  let masterDownloadUrl: string | null = null;
  let portraitDownloadUrl: string | null = null;
  let url9x16: string | null = null;
  let url1x1: string | null = null;
  const previewDownloadUrl: string | null = null;

  if (v.outputMasterR2Key) {
    try {
      masterDownloadUrl = await publicDownload(v.outputMasterR2Key, 60 * 60);
    } catch {
      masterDownloadUrl = null;
    }
  }
  if (!requiresAcceptance && v.outputPortraitR2Key) {
    try {
      portraitDownloadUrl = await publicDownload(
        v.outputPortraitR2Key,
        60 * 60,
      );
    } catch {
      portraitDownloadUrl = null;
    }
  }
  // New per-aspect derivatives (track 07). Nullable: legacy rows + per-
  // derivation failures leave the column null → UI hides the buttons.
  if (!requiresAcceptance && v.r2Key9x16) {
    try {
      url9x16 = await publicDownload(v.r2Key9x16, 60 * 60);
    } catch {
      url9x16 = null;
    }
  }
  if (!requiresAcceptance && v.r2Key1x1) {
    try {
      url1x1 = await publicDownload(v.r2Key1x1, 60 * 60);
    } catch {
      url1x1 = null;
    }
  }
  let urlWhatsapp: string | null = null;
  let url16x9Unbranded: string | null = null;
  if (!requiresAcceptance && v.r2KeyWhatsapp) {
    try {
      urlWhatsapp = await publicDownload(v.r2KeyWhatsapp, 60 * 60);
    } catch {
      urlWhatsapp = null;
    }
  }
  if (!requiresAcceptance && v.r2Key16x9Unbranded) {
    try {
      url16x9Unbranded = await publicDownload(v.r2Key16x9Unbranded, 60 * 60);
    } catch {
      url16x9Unbranded = null;
    }
  }

  // Poll JSON is an allowlist (status + gated download URLs). Storage
  // paths, frozen listing snapshots, and hold-settlement secrets stay in
  // the DB.
  return NextResponse.json({
    video: toPublicVideoPoll(v),
    steps: toPublicJobSteps(steps),
    masterDownloadUrl,
    portraitDownloadUrl,
    url9x16,
    url1x1,
    urlWhatsapp,
    previewDownloadUrl,
    requiresAcceptance,
    url16x9Unbranded,
    whatsappCutBytes: v.whatsappCutBytes,
    // The video page is only open while the listing is public.
    publicSlug:
      v.listing && isPublicListingVisible(v.listing) ? v.publicSlug : null,
    viewCount: countRow?.count ?? 0,
    listingId: v.listingId,
  });
});

import { randomBytes } from 'node:crypto';
import * as Sentry from '@sentry/nextjs';
import { NextResponse } from 'next/server';
import { and, asc, eq } from 'drizzle-orm';
import {
  actorRecordPredicate,
  checkAndIncrementUsage,
  db,
  getOrgContext,
  insertOutbox,
  listingPhotos,
  listings,
  lockWorkspaceTransition,
  notifyMemberCapReached,
  resolveWorkspaceScope,
  utcMonthPeriodKey,
  videos,
} from '@reeltor/db';
import { withAuth } from '@/lib/api';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { checkRateLimit } from '@/lib/rate-limit';
import {
  localeToLang,
  SUPPORTED_LANGUAGES,
  type Lang,
} from '@reeltor/media/voiceover-i18n';
import { isClosingTemplate } from '@reeltor/media/closing-templates';
import { getMusicTrack } from '@reeltor/media/music';
import { publicListingTitle } from '@reeltor/listings';
import { buildOverlayPrice } from '@/lib/overlay-price';

export const runtime = 'nodejs';

interface RouteContext {
  params: Promise<{ id: string }>;
}

function generateSlug(address: string): string {
  const base = address
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  const suffix = randomBytes(8).toString('hex');
  return `${base}-${suffix}`;
}

const RL_LIMIT = 10;
const RL_WINDOW_S = 60;

export const POST = withAuth(async (user, req, ctx: RouteContext) => {
  const { id: listingId } = await ctx.params;
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    throw err;
  }
  const scope = await resolveWorkspaceScope(user.id);

  const rl = await checkRateLimit(
    `listing-video:${user.id}`,
    RL_LIMIT,
    RL_WINDOW_S,
  );
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', retryAfter: rl.retryAfter },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
    );
  }

  let body: {
    vibe?: string;
    voiceover?: boolean;
    musicTrackId?: string | null;
    selectedPhotoIds?: unknown;
    language?: string;
    closingCardTemplate?: string;
  } = {};
  try {
    body = await req.json();
  } catch {
    /* empty body is fine — use defaults */
  }

  const vibe =
    body.vibe === 'warm' || body.vibe === 'modern' ? body.vibe : 'cinematic';
  const voiceover = body.voiceover !== false;
  const musicTrackId =
    body.musicTrackId && getMusicTrack(body.musicTrackId)
      ? body.musicTrackId
      : null;
  const language: Lang =
    body.language && (SUPPORTED_LANGUAGES as string[]).includes(body.language)
      ? (body.language as Lang)
      : localeToLang(user.locale);
  const closingCardTemplate = isClosingTemplate(body.closingCardTemplate)
    ? body.closingCardTemplate
    : null;
  const selectedPhotoIds = Array.isArray(body.selectedPhotoIds)
    ? body.selectedPhotoIds.filter((x): x is string => typeof x === 'string')
    : [];

  const [listing] = await db
    .select()
    .from(listings)
    .where(
      and(eq(listings.id, listingId), actorRecordPredicate(scope, listings)),
    );
  if (!listing) {
    return NextResponse.json({ error: 'listing not found' }, { status: 404 });
  }
  if (listing.isSample) {
    return NextResponse.json({ error: 'sample_read_only' }, { status: 403 });
  }

  const photos = await db
    .select()
    .from(listingPhotos)
    .where(eq(listingPhotos.listingId, listingId))
    .orderBy(asc(listingPhotos.orderIndex));
  if (photos.length === 0) {
    return NextResponse.json(
      { error: 'listing has no photos to feed the pipeline' },
      { status: 400 },
    );
  }

  const MAX_SELECTABLE_PHOTOS = 5;
  const keyFor = (p: (typeof photos)[number]): string =>
    p.touchedUpR2Key ?? p.r2Key;
  let sourcePhotos: string[];
  if (selectedPhotoIds.length > 0) {
    const byId = new Map(photos.map((p) => [p.id, p]));
    const invalid = selectedPhotoIds.filter((pid) => !byId.has(pid));
    if (invalid.length > 0) {
      return NextResponse.json(
        { error: 'invalid_photo_selection' },
        { status: 400 },
      );
    }
    sourcePhotos = selectedPhotoIds
      .slice(0, MAX_SELECTABLE_PHOTOS)
      .map((pid) => keyFor(byId.get(pid)!));
  } else {
    sourcePhotos = photos.map(keyFor);
  }

  const priceStr = buildOverlayPrice(
    listing.priceCents,
    listing.currency,
    listing.market,
  );

  const publicSlug = generateSlug(
    publicListingTitle({
      addressPublicPart: listing.addressPublicPart,
      neighborhood: listing.neighborhood,
      propertyType: listing.propertyType,
      slug: listing.slug,
    }),
  );

  try {
    const outcome = await db.transaction(async (tx) => {
      await lockWorkspaceTransition(tx, user.id);
      const currentScope = await resolveWorkspaceScope(user.id, tx);
      const [currentListing] = await tx
        .select()
        .from(listings)
        .where(
          and(
            eq(listings.id, listingId),
            actorRecordPredicate(currentScope, listings),
          ),
        )
        .for('update')
        .limit(1);
      if (!currentListing) {
        return { kind: 'not_found' as const };
      }

      if (currentListing.orgId) {
        const orgCtx = await getOrgContext(user.id);
        const cap = orgCtx?.membership.monthlyVideoCap ?? null;
        if (cap !== null) {
          const usage = await checkAndIncrementUsage(
            {
              ownerUserId: orgCtx!.org.ownerUserId,
              orgId: currentListing.orgId,
              memberUserId: user.id,
              kind: 'video',
              periodKey: utcMonthPeriodKey(),
              cap,
            },
            tx,
          );
          if (!usage.allowed) {
            return { kind: 'cap_reached' as const, cap };
          }
        }
      }

      const [row] = await tx
        .insert(videos)
        .values({
          userId: user.id,
          orgId: currentListing.orgId,
          listingId,
          status: 'queued',
          inputType: 'upload',
          sourceUrl: null,
          sourcePhotos,
          listingMeta: {
            address: publicListingTitle({
              addressPublicPart: listing.addressPublicPart,
              neighborhood: listing.neighborhood,
              propertyType: listing.propertyType,
              slug: listing.slug,
            }),
            price: priceStr,
            beds: listing.beds ?? undefined,
            baths: listing.baths ?? undefined,
            sqm: listing.m2 ?? undefined,
          },
          vibe,
          voiceover,
          musicTrackId,
          language,
          closingCardTemplate,
          publicSlug,
        })
        .returning();
      if (!row) throw new Error('failed to insert video');

      await insertOutbox(tx, {
        topic: 'process-video',
        dedupeKey: `process-video_${row.id}_${row.attemptToken}`,
        payload: { videoId: row.id, attemptToken: row.attemptToken },
      });
      return { kind: 'created' as const, row };
    });

    if (outcome.kind === 'not_found') {
      return NextResponse.json({ error: 'listing not found' }, { status: 404 });
    }
    if (outcome.kind === 'cap_reached') {
      await notifyMemberCapReached(user.id, 'video');
      return NextResponse.json(
        { error: 'cap_reached', kind: 'video', cap: outcome.cap },
        { status: 429 },
      );
    }
    return NextResponse.json({ id: outcome.row.id }, { status: 201 });
  } catch (err) {
    Sentry.captureException(err, {
      tags: { area: 'video-create' },
      extra: { listingId, userId: user.id },
    });
    return NextResponse.json({ error: 'video_create_failed' }, { status: 500 });
  }
});

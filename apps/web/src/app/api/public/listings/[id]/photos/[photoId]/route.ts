import { NextResponse } from 'next/server';
import {
  isFeedPhotoRequest,
  isPublicMediaId,
  resolvePublicPhotoKey,
} from '@/lib/public-cover';
import { servePublicImage } from '@/lib/public-image-response';

export const runtime = 'nodejs';

/** A few hundred listings with full galleries, imported in one go. */
const FEED_PHOTOS_PER_MINUTE = 6000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resized gallery photo for a publicly visible listing
 * (`?w=160|480|960|1600`). Only photos flagged public on a published listing
 * resolve; demo listings may also address their catalogue fallback photos.
 */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string; photoId: string }> },
) {
  const { id, photoId } = await ctx.params;
  if (!UUID_RE.test(id) || !isPublicMediaId(photoId)) {
    return new NextResponse(null, { status: 404 });
  }
  return servePublicImage(
    req,
    () => resolvePublicPhotoKey(id, photoId),
    isFeedPhotoRequest(req, photoId)
      ? { rateLimitScope: 'feed-photo', ipLimit: FEED_PHOTOS_PER_MINUTE }
      : { rateLimitScope: 'photo' },
  );
}

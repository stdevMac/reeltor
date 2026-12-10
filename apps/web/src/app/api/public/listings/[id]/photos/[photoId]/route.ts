import { NextResponse } from 'next/server';
import { isPublicMediaId, resolvePublicPhotoKey } from '@/lib/public-cover';
import { servePublicImage } from '@/lib/public-image-response';

export const runtime = 'nodejs';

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
  return servePublicImage(req, () => resolvePublicPhotoKey(id, photoId), {
    rateLimitScope: 'photo',
  });
}

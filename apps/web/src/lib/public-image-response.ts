import { NextResponse } from 'next/server';
import { getObjectBuffer } from '@reeltor/storage-notify/r2';
import { isThumbnailWidth, renderThumbnail } from '@reeltor/media/thumbnail';
import { checkRateLimit, clientIpFromHeaders } from '@/lib/rate-limit';
import { coverVersion } from '@/lib/public-cover';

const RL_IP_LIMIT = 240;
const RL_WINDOW_S = 60;

/**
 * Shared body of the public image endpoints (`/cover`, `/photos/:photoId`).
 *
 * Listing photos are stored at capture resolution (300–800 KB JPEGs) and the
 * public pages were shipping them as-is into 60–500 px slots. The endpoints
 * resize on first request and rely on long cache headers so the CDN in front
 * of the app serves every repeat. Authorisation happens in `resolveKey`,
 * always by listing/photo id — never by raw key — so this cannot be used to
 * read arbitrary objects.
 */
export async function servePublicImage(
  req: Request,
  resolveKey: () => Promise<string | null>,
  opts: { defaultWidth?: number; rateLimitScope: string; ipLimit?: number },
): Promise<NextResponse> {
  const url = new URL(req.url);
  const width = Number(url.searchParams.get('w') ?? String(opts.defaultWidth ?? 480));
  if (!isThumbnailWidth(width)) {
    return NextResponse.json({ error: 'bad_width' }, { status: 400 });
  }

  const ip = clientIpFromHeaders(new Headers(req.headers));
  const rl = await checkRateLimit(
    `public-image:${opts.rateLimitScope}:ip:${ip}`,
    opts.ipLimit ?? RL_IP_LIMIT,
    RL_WINDOW_S,
  );
  if (!rl.allowed) {
    return new NextResponse(null, {
      status: 429,
      headers: { 'Retry-After': String(rl.retryAfter) },
    });
  }

  const key = await resolveKey();
  if (!key) {
    return new NextResponse(null, {
      status: 404,
      headers: { 'Cache-Control': 'public, max-age=300' },
    });
  }

  // A stale `v` means the photo was replaced after the page was cached; still
  // serve the current object rather than 404 so galleries never go blank.
  const version = coverVersion(key);
  const cacheControl =
    url.searchParams.get('v') === version
      ? 'public, max-age=86400, s-maxage=2592000, immutable'
      : 'public, max-age=3600, s-maxage=86400';

  try {
    const source = await getObjectBuffer(key);
    const body = await renderThumbnail(source, width);
    return new NextResponse(new Uint8Array(body), {
      status: 200,
      headers: {
        'Content-Type': 'image/webp',
        'Content-Length': String(body.byteLength),
        'Cache-Control': cacheControl,
        ETag: `"${version}-${width}"`,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    console.warn(`[public-image] ${opts.rateLimitScope} render failed:`, (err as Error).message);
    return new NextResponse(null, { status: 404 });
  }
}

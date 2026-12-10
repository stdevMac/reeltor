import { NextResponse } from 'next/server';
import { resolvePublicCoverKey } from '@/lib/public-cover';
import { servePublicImage } from '@/lib/public-image-response';

export const runtime = 'nodejs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Card thumbnail for a publicly visible listing's cover photo (`?w=480|960`). */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return new NextResponse(null, { status: 404 });
  return servePublicImage(req, () => resolvePublicCoverKey(id), {
    rateLimitScope: 'cover',
  });
}

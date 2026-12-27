import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db, videos, videoEvents, listings } from '@reeltor/db';
import { isPublicListingVisible } from '@reeltor/listings';
import { checkRateLimit, clientIpFromHeaders } from '@/lib/rate-limit';

export const runtime = 'nodejs';

const VALID_EVENTS = ['page_view', 'video_play', 'video_complete', 'cta_click'];

// page_view dedup window: one counted view per visitor (hashed ip+ua+slug) per
// 30 minutes. Mirrors recordListingEvent's 1h view-dedup intent — keeps the
// viewCount (count(*) of page_view) from being inflated by a single visitor
// reloading the page. Implemented as a short-TTL Redis key (limit 1) rather than
// a DB row so it needs no schema column. (Retention purge of old rows is out of
// scope.)
const PAGE_VIEW_DEDUP_WINDOW_S = 30 * 60;

// The Referer/User-Agent headers are attacker-controlled and the columns are
// unbounded text — cap them so a malicious client can't bloat the table.
const HEADER_MAX_LEN = 512;

export async function POST(
  req: Request,
  ctx: { params: Promise<{ slug: string }> },
) {
  const { slug } = await ctx.params;

  const ip = clientIpFromHeaders(new Headers(req.headers));
  // M-4: IP-global ceiling FIRST. The previous key was
  // `video-events:${ip}:${slug}`, so an attacker rotating the
  // attacker-chosen slug minted a fresh budget every time and could
  // flood video_events at will. Keep a per-(ip,slug) burst limit for
  // organic multi-tab reloads of one share link, but never let slug
  // rotation bypass the IP budget.
  const ipGlobal = await checkRateLimit(`video-events:${ip}`, 30, 10);
  if (!ipGlobal.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', retryAfter: ipGlobal.retryAfter },
      { status: 429, headers: { 'Retry-After': String(ipGlobal.retryAfter) } },
    );
  }
  const rl = await checkRateLimit(`video-events:${ip}:${slug}`, 10, 10);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', retryAfter: rl.retryAfter },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
    );
  }

  const [video] = await db
    .select({
      id: videos.id,
      status: videos.status,
      listingId: videos.listingId,
    })
    .from(videos)
    .where(eq(videos.publicSlug, slug));

  // D-f (L28/L14): mirror the GET payload route's gates so an attacker/crawler
  // can't pre-seed view counts for videos that aren't publicly live. Require a
  // `ready` video, and — when linked — a publishable, non-sample, non-demo listing.
  if (!video || video.status !== 'ready') {
    return NextResponse.json({ error: 'not found' }, { status: 404 });
  }
  if (!video.listingId) {
    return NextResponse.json({ error: 'not found' }, { status: 404 });
  }
  const [listing] = await db
    .select({
      status: listings.status,
      isSample: listings.isSample,
      isDemo: listings.isDemo,
      isPublished: listings.isPublished,
    })
    .from(listings)
    .where(eq(listings.id, video.listingId))
    .limit(1);
  if (!listing || !isPublicListingVisible(listing)) {
    return NextResponse.json({ error: 'not found' }, { status: 404 });
  }

  let body: { event?: string } | null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid body' }, { status: 400 });
  }

  if (!body?.event || !VALID_EVENTS.includes(body.event)) {
    return NextResponse.json({ error: 'invalid event' }, { status: 400 });
  }

  const referer = req.headers.get('referer');
  const userAgent = req.headers.get('user-agent');

  // Dedup page_view per visitor: a single browser reloading the page in quick
  // succession must not inflate the view count. We hash ip+ua+slug into an
  // opaque key (no PII on disk) and use a limit-1 short-TTL Redis window — the
  // first hit is allowed, subsequent hits inside the window are suppressed. The
  // limiter fails open during a Redis outage, which is the right default here
  // (briefly over-counting views is harmless).
  if (body.event === 'page_view') {
    const visitorHash = createHash('sha256')
      .update(`${ip}::${userAgent ?? ''}::${slug}`)
      .digest('hex');
    const dedup = await checkRateLimit(
      `video-pageview-dedup:${visitorHash}`,
      1,
      PAGE_VIEW_DEDUP_WINDOW_S,
    );
    if (!dedup.allowed) {
      return NextResponse.json({ ok: true, deduped: true });
    }
  }

  await db.insert(videoEvents).values({
    videoId: video.id,
    event: body.event,
    referrer: referer ? referer.slice(0, HEADER_MAX_LEN) : null,
    userAgent: userAgent ? userAgent.slice(0, HEADER_MAX_LEN) : null,
  });

  return NextResponse.json({ ok: true });
}

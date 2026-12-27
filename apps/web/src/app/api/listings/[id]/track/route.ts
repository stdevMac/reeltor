/**
 * POST /api/listings/[id]/track  (Track 11)
 *
 * Public, unauthenticated beacon endpoint called from the public listing
 * page. Records a 'view', 'wa_click', or 'contact_open' event used by the
 * per-listing analytics panel on /app/listings/<id>.
 *
 * Body:
 *   { kind: 'view' | 'wa_click' | 'contact_open' | 'video_play' | 'share' }
 *   (visitorHashSalt is NOT accepted — M-3; salt is server-only)
 *
 * Returns:
 *   204 No Content                       — success (also returned for the
 *                                          dedupe-suppressed case, since
 *                                          the client has no business
 *                                          knowing whether its beacon was
 *                                          merged with a recent identical
 *                                          one)
 *   400 { error: 'bad_kind' }            — kind not in the enum
 *   400 { error: 'invalid_json' }
 *   404 { error: 'unknown_listing' }     — listing id doesn't exist (or
 *                                          was deleted)
 *   429 { error: 'rate_limited' }        — 5 per 5 s per IP
 *
 * Why this route is public/unauthenticated: the listing page is public and
 * a non-trivial fraction of agents will send these links to leads who are
 * not logged into anything. Authority of the agent is encoded via the
 * (listing_id → users.id) foreign key, which we resolve server-side before
 * insert.
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { db, listings, LISTING_EVENT_KINDS } from '@reeltor/db';
import { isPublicListingVisible } from '@reeltor/listings';
import {
  computeVisitorHash,
  isValidKind,
  recordListingEvent,
} from '@/lib/listing-events';
import { checkRateLimit, clientIpFromHeaders } from '@/lib/rate-limit';

export const runtime = 'nodejs';

interface RouteContext {
  params: Promise<{ id: string }>;
}

// M-3: visitorHashSalt used to be accepted and mixed into the visitor hash.
// A client rotating the salt made every beacon a new "visitor" (~86,400
// fabricated view/wa_click rows/day per IP on a victim's listing, also
// falsely tripping first_share). Salt is server-only now (LISTING_EVENT_SALT
// / AUTH_SECRET inside computeVisitorHash). Extra body fields are stripped
// by zod — do not re-add a client salt.
const Body = z.object({
  kind: z.enum(LISTING_EVENT_KINDS),
});

// 1 rps per IP sustained, with room for the burst a real page load makes: the
// mount 'view' and an autoplaying hero's 'video_play' (or a quick CTA click)
// arrive in the same second, and the client marks a beacon as sent for an hour
// whether or not it was accepted.
const RL_LIMIT = 5;
const RL_WINDOW_S = 5;

export async function POST(req: Request, ctx: RouteContext) {
  const { id: listingId } = await ctx.params;
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }
  const parsed = Body.safeParse(raw);
  if (!parsed.success) {
    // Distinguish "kind isn't in the enum" vs "body is malformed" so the
    // client can decide whether to retry or bail.
    const kindIssue = parsed.error.issues.some((i) =>
      i.path.includes('kind'),
    );
    if (kindIssue || !isValidKind((raw as { kind?: unknown })?.kind)) {
      return NextResponse.json({ error: 'bad_kind' }, { status: 400 });
    }
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }

  // Read headers off the Request directly (rather than next/headers) so the
  // handler is callable inside vitest's plain Request flow as well as
  // production. The shape (a `Headers` instance) is identical either way.
  const hdrs = req.headers;
  const ip = clientIpFromHeaders(hdrs);
  const rl = await checkRateLimit(
    `listing-track:${ip}`,
    RL_LIMIT,
    RL_WINDOW_S,
  );
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', retryAfter: rl.retryAfter },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
    );
  }

  // L4: `listings.id` is a Postgres uuid column. A non-UUID path segment fed
  // into `eq()` makes Postgres raise 22P02 → a bare HTTP 500. Validate the
  // shape first and fold a malformed id into the same 404 a valid-but-unknown
  // id already yields — a prober learns nothing either way.
  if (!z.string().guid().safeParse(listingId).success) {
    return NextResponse.json({ error: 'unknown_listing' }, { status: 404 });
  }

  // Resolve listing → user. Single indexed PK lookup, cheap.
  const [listing] = await db
    .select({
      id: listings.id,
      userId: listings.userId,
      status: listings.status,
      isPublished: listings.isPublished,
      isSample: listings.isSample,
      isDemo: listings.isDemo,
    })
    .from(listings)
    .where(eq(listings.id, listingId))
    .limit(1);
  // D-f (L29): the listing UUID is rendered into public /p HTML, so this beacon
  // is callable by anyone. Only record analytics for a listing whose public
  // page actually renders — match getListingPublicBySlug's gate exactly
  // (publishable status incl. pending/sold/rented, never a sample). A
  // draft/archived/sample row is treated as "unknown" so its private analytics
  // panel never gets polluted with events no visitor could generate.
  if (!listing || !isPublicListingVisible(listing)) {
    return NextResponse.json({ error: 'unknown_listing' }, { status: 404 });
  }

  const userAgent = hdrs.get('user-agent') ?? '';
  const acceptLanguage = hdrs.get('accept-language') ?? '';
  const locale = acceptLanguage.split(',')[0]?.slice(0, 8) || null;
  // M-3: hash from server-observed ip + UA + listing only. Never mix a
  // client-supplied salt (see Body schema comment).
  const visitorHash = computeVisitorHash({
    ip,
    userAgent,
    listingId: listing.id,
  });

  await recordListingEvent({
    listingId: listing.id,
    userId: listing.userId,
    kind: parsed.data.kind,
    visitorHash,
    locale,
  });

  // 204 — the client has no consumable payload here; keeping the response
  // body-less also means a curl-prober won't get a useful echo back.
  return new NextResponse(null, { status: 204 });
}

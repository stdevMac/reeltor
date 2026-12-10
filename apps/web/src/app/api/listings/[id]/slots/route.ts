import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db, listings } from '@reeltor/db';
import { computeOpenSlots } from '@reeltor/scheduling';
import { isPubliclyServeable } from '@reeltor/listings';
import { checkRateLimit, clientIpFromHeaders } from '@/lib/rate-limit';

export const runtime = 'nodejs';

interface Ctx { params: Promise<{ id: string }> }

export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;

  // M6: this endpoint is PUBLIC and anonymous, so rate-limit by client IP
  // (keyed per listing). 10 lookups per IP per listing per minute is plenty for
  // a genuine booking form yet blunts scripted enumeration of agent calendars.
  // Gate BEFORE the listing DB query. Fails open if Redis is down (see
  // checkRateLimit).
  const ip = clientIpFromHeaders(req.headers);
  const rl = await checkRateLimit(`slots:${ip}:${id}`, 10, 60);
  if (!rl.allowed) {
    return NextResponse.json(
      { ok: false, error: 'rate_limited', retryAfter: rl.retryAfter },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
    );
  }

  // L4: `listings.id` is a Postgres uuid column, so a non-UUID path segment
  // would make `eq()` raise 22P02 → a bare HTTP 500. Validate the shape before
  // any DB query and fold a malformed id into the same 404 a valid-but-unknown
  // id already yields (an unbookable listing, from the caller's POV).
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ ok: false, error: 'bookings_unavailable' }, { status: 404 });
  }

  const [listing] = await db
    .select({
      userId: listings.userId,
      orgId: listings.orgId,
      accepts: listings.acceptsViewings,
      status: listings.status,
      isPublished: listings.isPublished,
      isSample: listings.isSample,
      isDemo: listings.isDemo,
    })
    .from(listings)
    .where(eq(listings.id, id))
    .limit(1);
  // L35 / F-027: sample (onboarding seed) AND isDemo (public showcase) rows may
  // look active + accepting viewings, but they must never expose real calendars.
  // Align with the book page's isPubliclyServeable gate.
  if (
    !listing ||
    !listing.accepts ||
    !isPubliclyServeable(listing)
  ) {
    return NextResponse.json({ ok: false, error: 'bookings_unavailable' }, { status: 404 });
  }
  const slots = await computeOpenSlots(listing.userId, {
    workspaceOrgId: listing.orgId,
  });
  return NextResponse.json({
    ok: true,
    slots: slots.map((s) => ({ startAt: s.startUtc.toISOString(), endAt: s.endUtc.toISOString() })),
  });
}

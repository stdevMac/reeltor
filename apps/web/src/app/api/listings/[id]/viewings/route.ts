import { NextResponse } from 'next/server';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import {
  AssignedRecordCollisionError,
  conversations,
  db,
  insertOutbox,
  leads,
  listings,
  agentProfile,
  users,
} from '@reeltor/db';
import {
  requestViewing,
  getOrCreateSchedulingSettings,
  computeOpenSlots,
  countBuyerPendingHolds,
  countAgentPendingHolds,
  MAX_BUYER_PENDING_HOLDS,
  MAX_AGENT_PENDING_HOLDS,
} from '@reeltor/scheduling';
import { appLink } from '@reeltor/storage-notify/notify';
import { env } from '@/env';
import { maybeCelebrateFirstLead } from '@/lib/first-lead';
import { findOrCreateConversation } from '@/lib/viewing-conversation';
import { checkRateLimit, clientIpFromHeaders } from '@/lib/rate-limit';
import { verifyCaptcha } from '@/lib/captcha';
import { isPubliclyServeable } from '@reeltor/listings';

export const runtime = 'nodejs';

interface Ctx {
  params: Promise<{ id: string }>;
}

const Body = z.object({
  name: z.string().min(1).max(120),
  whatsapp: z.string().regex(/^\+[1-9][0-9]{6,14}$/),
  startAt: z.string().datetime(),
  note: z.string().max(500).optional(),
  // Optional CAPTCHA token (ALTCHA or Turnstile). No-op when CAPTCHA_PROVIDER=none.
  turnstileToken: z.string().optional(),
  captchaToken: z.string().optional(),
});

function e164ToJid(e164: string): string {
  return `${e164.replace(/[^0-9]/g, '')}@s.whatsapp.net`;
}

export async function POST(req: Request, ctx: Ctx) {
  const { id: listingId } = await ctx.params;
  if (!z.string().guid().safeParse(listingId).success) {
    return NextResponse.json(
      { ok: false, error: 'bookings_unavailable' },
      { status: 404 },
    );
  }
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'invalid_json' },
      { status: 400 },
    );
  }
  const parsed = Body.safeParse(json);
  if (!parsed.success)
    return NextResponse.json(
      { ok: false, error: 'invalid_body' },
      { status: 400 },
    );
  const { name, whatsapp, startAt, note, turnstileToken, captchaToken } = parsed.data;

  // Spec §B: rate-limit by IP+listing. 5 booking attempts per IP per listing
  // per hour is plenty for a genuine buyer and blunts scripted abuse. Fails
  // open if Redis is down (see checkRateLimit).
  const ip = clientIpFromHeaders(req.headers);
  const rl = await checkRateLimit(`viewing-book:${ip}:${listingId}`, 5, 3600);
  if (!rl.allowed) {
    return NextResponse.json(
      { ok: false, error: 'rate_limited', retryAfter: rl.retryAfter },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
    );
  }

  // Human-challenge gate. This endpoint is PUBLIC and every accepted booking
  // fans out a real WhatsApp ping + an agent email + DB rows, so — like the
  // listing-chat first turn — it's Turnstile-gated when configured. The per-IP
  // limit above is bypassable (rotate source IPs); a CAPTCHA raises the cost of
  // scripted flooding regardless of IP spread. verifyTurnstile is a no-op when
  // Turnstile is disabled (no secret), so dev / no-Turnstile deployments are
  // unaffected, and it fails CLOSED on a verification outage. The per-IP +
  // per-agent rate limits remain as secondary defenses. Tokens are single-use,
  // so the form refreshes the challenge before a slot-taken (409) retry.
  if (!(await verifyCaptcha(captchaToken ?? turnstileToken ?? ''))) {
    return NextResponse.json({ ok: false, error: 'captcha' }, { status: 403 });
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
      label: listings.addressPublicPart,
    })
    .from(listings)
    .where(eq(listings.id, listingId))
    .limit(1);
  // L35 / F-027: sample (onboarding seed) AND isDemo (public showcase) rows may
  // be active + accept viewings, but they must never accept public bookings.
  // Align with /p/[slug]/book (isPubliclyServeable).
  if (!listing || !listing.accepts || !isPubliclyServeable(listing)) {
    return NextResponse.json(
      { ok: false, error: 'bookings_unavailable' },
      { status: 404 },
    );
  }

  // Second rate-limit dimension, keyed on the AGENT (listing owner), NOT the
  // client IP. This endpoint is PUBLIC and every successful booking fans out a
  // real WhatsApp ping + an email to the agent + creates DB rows. The per-IP
  // limit above is bypassable (an attacker rotates source IPs to flood ONE
  // agent's notifications). This bound caps total bookings per agent per hour
  // regardless of how the traffic is spread across IPs — mirrors the per-agent
  // ceiling listing-chat already keeps alongside its per-IP limit. 30/hour is
  // far above any real single-agent booking cadence yet well below a flood.
  const agentRl = await checkRateLimit(
    `viewing-book-agent:${listing.userId}`,
    30,
    3600,
  );
  if (!agentRl.allowed) {
    return NextResponse.json(
      { ok: false, error: 'rate_limited', retryAfter: agentRl.retryAfter },
      { status: 429, headers: { 'Retry-After': String(agentRl.retryAfter) } },
    );
  }

  const settings = await getOrCreateSchedulingSettings(listing.userId);
  const start = new Date(startAt);
  const end = new Date(start.getTime() + settings.slotLengthMin * 60_000);

  // Validate startAt against the agent's ACTUAL open slots — enforces the
  // availability windows / min-notice / horizon the agent configured. The DB
  // EXCLUDE constraint only stops double-booking; without this an attacker (or
  // a stale form) could book any arbitrary timestamp (3am, outside hours,
  // past min-notice) and still fan out the agent notifications. computeOpenSlots
  // is the same source the GET /slots route serves to the booking form, so a
  // legitimate pick always matches. Compare on the slot START instant.
  const openSlots = await computeOpenSlots(listing.userId, {
    workspaceOrgId: listing.orgId,
  });
  const startMs = start.getTime();
  const isOpenSlot = openSlots.some((s) => s.startUtc.getTime() === startMs);
  if (!isOpenSlot) {
    return NextResponse.json(
      { ok: false, error: 'slot_unavailable' },
      { status: 409 },
    );
  }

  let conversationId: string;
  let buyerJid: string;
  try {
    ({ conversationId, buyerJid } = await findOrCreateConversation({
      userId: listing.userId,
      listingId,
      buyerE164: whatsapp,
      buyerName: name,
    }));
  } catch (error) {
    if (error instanceof AssignedRecordCollisionError) {
      return NextResponse.json(
        { ok: false, error: 'contact_assigned_to_another_agent' },
        { status: 409 },
      );
    }
    throw error;
  }

  // M8: cap this buyer's concurrent future pending holds against this agent.
  // Each pending hold removes its slot from computeOpenSlots for the whole hold
  // window, so an unbounded buyer (or a buggy retrying client) could tie up the
  // agent's calendar with un-confirmable holds. Keyed on the buyer's WhatsApp
  // number + conversation, both of which we now have.
  const now = new Date();
  const heldCount = await countBuyerPendingHolds(
    listing.userId,
    { buyerWhatsappE164: whatsapp, conversationId },
    now,
  );
  if (heldCount >= MAX_BUYER_PENDING_HOLDS) {
    return NextResponse.json(
      { ok: false, error: 'too_many_holds' },
      { status: 429 },
    );
  }

  // SEC-02: global pending-hold ceiling per agent — rotating buyer identities
  // each under MAX_BUYER_PENDING_HOLDS must not exhaust the whole calendar.
  const agentHeld = await countAgentPendingHolds(listing.userId, now);
  if (agentHeld >= MAX_AGENT_PENDING_HOLDS) {
    return NextResponse.json(
      { ok: false, error: 'agent_holds_full' },
      { status: 429 },
    );
  }

  // Load message presentation before the booking transaction so the
  // agent_new_request payload can commit atomically with the hold.
  const [profile] = await db
    .select({
      personalE164: agentProfile.personalWhatsappE164,
      displayName: agentProfile.displayName,
      timezone: agentProfile.timezone,
    })
    .from(agentProfile)
    .where(eq(agentProfile.userId, listing.userId))
    .limit(1);
  const [owner] = await db
    .select({ locale: users.locale, email: users.email })
    .from(users)
    .where(eq(users.id, listing.userId))
    .limit(1);
  const agentLocale: 'en' | 'es-AR' | 'pt-BR' =
    owner?.locale === 'es-AR' || owner?.locale === 'pt-BR'
      ? owner.locale
      : 'en';
  const inboxHref = appLink(env.APP_URL, owner?.locale ?? null, '/app/inbox');
  const whenText = new Intl.DateTimeFormat(owner?.locale ?? undefined, {
    timeZone: profile?.timezone ?? 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(start);

  const res = await requestViewing({
    userId: listing.userId,
    listingId,
    conversationId,
    buyerJid,
    buyerName: name,
    buyerWhatsappE164: whatsapp,
    startAt: start,
    endAt: end,
    source: 'public_page',
    holdExpiryHours: settings.holdExpiryHours,
    notes: note ?? null,
    // L33: thread the agent's travel buffer so requestViewing rejects a hold
    // that lands within bufferMin of an already-booked viewing (the DB EXCLUDE
    // constraint only blocks raw overlap).
    bufferMin: settings.bufferMin,
    onCreated: async (viewing, tx) => {
      await tx
        .update(conversations)
        .set({ lastMessageAt: now, pendingContact: false })
        .where(eq(conversations.id, conversationId));
      await tx
        .insert(leads)
        .values({
          userId: listing.userId,
          orgId: listing.orgId,
          conversationId,
          listingId,
          buyerJid,
          preferences: { source: 'viewing_request', phone: whatsapp },
          state: 'soft',
          lastUpdatedAt: now,
          lastMessageAt: now,
        })
        .onConflictDoNothing();
      await insertOutbox(tx, {
        topic: 'viewing-notification',
        dedupeKey: `viewing-request_${viewing.id}`,
        payload: {
          notification: {
            kind: 'agent_new_request',
            userId: listing.userId,
            viewingId: viewing.id,
            buyerName: name,
            startAtIso: start.toISOString(),
            listingLabel: listing.label ?? null,
            agentPersonalJid: profile?.personalE164
              ? e164ToJid(profile.personalE164)
              : null,
            inboxUrl: inboxHref,
            agentTimezone: profile?.timezone ?? null,
            locale: owner?.locale ?? null,
          },
          ...(owner?.email ? {
            email: {
              to: owner.email,
              agentDisplayName: profile?.displayName ?? 'there',
              agentLocale,
              buyerName: name,
              whenText,
              listingLabel: listing.label ?? null,
              inboxHref,
              calendar: {
                viewingId: viewing.id,
                startAtIso: start.toISOString(),
                endAtIso: end.toISOString(),
              },
            },
            emailDelivery: {
              state: 'pending',
              idempotencyKey: `viewing-request_${viewing.id}`,
            },
          } : {}),
        },
      });
    },
  });
  if (!res.ok) {
    if (res.reason === 'agent_holds_full') {
      return NextResponse.json(
        { ok: false, error: 'agent_holds_full' },
        { status: 429 },
      );
    }
    if (res.reason === 'buyer_holds_full') {
      return NextResponse.json(
        { ok: false, error: 'buyer_holds_full' },
        { status: 409 },
      );
    }
    return NextResponse.json(
      { ok: false, error: 'slot_taken' },
      { status: 409 },
    );
  }

  await maybeCelebrateFirstLead({
    userId: listing.userId,
    listingId,
    buyerName: name,
    locale: agentLocale,
  });

  return NextResponse.json({
    ok: true,
    viewingId: res.viewing.id,
    startAtIso: res.viewing.startAt.toISOString(),
    endAtIso: res.viewing.endAt.toISOString(),
    ...(res.viewing.buyerToken ? { buyerToken: res.viewing.buyerToken } : {}),
    heldUntilIso: new Date(
      Date.now() + settings.holdExpiryHours * 3.6e6,
    ).toISOString(),
  });
}

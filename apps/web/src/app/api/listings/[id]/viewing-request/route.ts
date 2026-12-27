import { NextResponse } from 'next/server';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import {
  AssignedRecordCollisionError,
  agentProfile,
  conversations,
  db,
  leads,
  listings,
  messages,
  users,
} from '@reeltor/db';
import { isPubliclyServeable, publicListingTitle } from '@reeltor/listings';
import { getMessages } from '@reeltor/i18n';
import { notifyLeadArrived } from '@reeltor/storage-notify/notify';
import { env } from '@/env';
import { verifyCaptcha } from '@/lib/captcha';
import { maybeCelebrateFirstLead, pickLeadLocale } from '@/lib/first-lead';
import { normalizePhoneE164 } from '@/lib/normalize-phone';
import { checkRateLimit, clientIpFromHeaders } from '@/lib/rate-limit';
import { findOrCreateConversation } from '@/lib/viewing-conversation';

export const runtime = 'nodejs';

interface Ctx {
  params: Promise<{ id: string }>;
}

const Body = z.object({
  name: z.string().trim().min(1).max(120),
  phone: z.string().trim().min(6).max(40),
  preferredTime: z.string().trim().min(2).max(240),
  hp: z.string().max(200).optional(),
  captchaToken: z.string().optional(),
  turnstileToken: z.string().optional(),
});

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
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: 'invalid_body' },
      { status: 400 },
    );
  }

  const { name, phone, preferredTime, hp, captchaToken, turnstileToken } =
    parsed.data;

  // Honeypot tripped → bot submission. Answer 200 silently without hitting
  // Redis, DB, or agent notifications.
  if (hp && hp.trim().length > 0) {
    return NextResponse.json({ ok: true });
  }

  const ip = clientIpFromHeaders(req.headers);
  const rl = await checkRateLimit(`viewing-request:${ip}:${listingId}`, 5, 3600);
  if (!rl.allowed) {
    return NextResponse.json(
      { ok: false, error: 'rate_limited', retryAfter: rl.retryAfter },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
    );
  }

  if (!(await verifyCaptcha(captchaToken ?? turnstileToken ?? ''))) {
    return NextResponse.json({ ok: false, error: 'captcha' }, { status: 403 });
  }

  const [listing] = await db
    .select({
      id: listings.id,
      userId: listings.userId,
      orgId: listings.orgId,
      slug: listings.slug,
      accepts: listings.acceptsViewings,
      status: listings.status,
      isPublished: listings.isPublished,
      isSample: listings.isSample,
      isDemo: listings.isDemo,
      market: listings.market,
      addressPublicPart: listings.addressPublicPart,
      neighborhood: listings.neighborhood,
      propertyType: listings.propertyType,
    })
    .from(listings)
    .where(eq(listings.id, listingId))
    .limit(1);

  if (!listing || !listing.accepts || !isPubliclyServeable(listing)) {
    return NextResponse.json(
      { ok: false, error: 'bookings_unavailable' },
      { status: 404 },
    );
  }

  const agentRl = await checkRateLimit(
    `viewing-request-agent:${listing.userId}`,
    30,
    3600,
  );
  if (!agentRl.allowed) {
    return NextResponse.json(
      { ok: false, error: 'rate_limited', retryAfter: agentRl.retryAfter },
      { status: 429, headers: { 'Retry-After': String(agentRl.retryAfter) } },
    );
  }

  const [[profile], [owner]] = await Promise.all([
    db
      .select({
        displayName: agentProfile.displayName,
        market: agentProfile.market,
      })
      .from(agentProfile)
      .where(eq(agentProfile.userId, listing.userId))
      .limit(1),
    db
      .select({
        email: users.email,
        locale: users.locale,
      })
      .from(users)
      .where(eq(users.id, listing.userId))
      .limit(1),
  ]);

  const phoneE164 = normalizePhoneE164(
    phone,
    listing.market ?? profile?.market,
  );
  if (!phoneE164) {
    return NextResponse.json(
      { ok: false, error: 'invalid_phone' },
      { status: 400 },
    );
  }

  let conversationId: string;
  let buyerJid: string;
  try {
    ({ conversationId, buyerJid } = await findOrCreateConversation({
      userId: listing.userId,
      listingId,
      buyerE164: phoneE164,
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

  const now = new Date();
  // Read by the agent in the inbox and in the lead email: their language.
  const threadLocale = pickLeadLocale(owner?.locale);
  const listingTitle = publicListingTitle(listing, threadLocale);
  const bodyText = getMessages(threadLocale)
    .ai.webViewingRequest.replace('{listing}', () => listingTitle)
    .replace('{time}', () => preferredTime);

  await db.transaction(async (tx) => {
    await tx.insert(messages).values({
      conversationId,
      direction: 'in',
      senderJid: buyerJid,
      bodyText,
      aiMeta: {
        source: 'viewing_request',
        preferredTime,
      },
    });
    await tx
      .update(conversations)
      .set({
        lastMessageAt: now,
        buyerName: name,
        pendingContact: false,
      })
      .where(eq(conversations.id, conversationId));
    await tx
      .insert(leads)
      .values({
        userId: listing.userId,
        orgId: listing.orgId,
        conversationId,
        listingId,
        buyerJid,
        preferences: { source: 'viewing_request', phone: phoneE164 },
        state: 'soft',
        lastUpdatedAt: now,
        lastMessageAt: now,
      })
      .onConflictDoNothing();
  });

  if (owner?.email) {
    try {
      await notifyLeadArrived({
        to: owner.email,
        agentDisplayName: profile?.displayName ?? 'there',
        agentLocale: threadLocale,
        buyerName: name,
        bodyPreview: bodyText,
        threadHref: `${env.APP_URL}/${threadLocale}/app/inbox/${conversationId}`,
      });
    } catch (err) {
      console.warn('[viewing-request] notifyLeadArrived failed', err);
    }
  }

  await maybeCelebrateFirstLead({
    userId: listing.userId,
    listingId,
    buyerName: name,
    locale: threadLocale,
  });

  return NextResponse.json({ ok: true, conversationId });
}

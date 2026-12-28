import { NextResponse } from 'next/server';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import {
  agentProfile,
  conversations,
  db,
  insertOutbox,
  listings,
  users,
} from '@reeltor/db';
import { cancelViewingByBuyerToken } from '@reeltor/scheduling';
import { viewingLabelForBuyer } from '@reeltor/listings';
import { viewingLink } from '@reeltor/storage-notify/notify';
import { env } from '@/env';
import { pickLeadLocale } from '@/lib/first-lead';
import { checkRateLimit, clientIpFromHeaders } from '@/lib/rate-limit';

export const runtime = 'nodejs';

interface Ctx {
  params: Promise<{ token: string }>;
}
const TOKEN_RE = /^[0-9a-f]{32}$/;
const FALLBACK_BUYER = {
  en: 'A buyer',
  'es-AR': 'Un comprador',
  'pt-BR': 'Um comprador',
} as const;
// Rescheduling is a cancel plus a fresh booking on the public page, so the API
// surface stays one verb. The page links straight to /p/<slug>/book afterwards.
const Body = z.object({ action: z.literal('cancel') });

export async function POST(req: Request, ctx: Ctx) {
  const { token } = await ctx.params;
  if (!TOKEN_RE.test(token)) {
    return NextResponse.json({ ok: false, error: 'not_found' }, { status: 404 });
  }
  const ip = clientIpFromHeaders(req.headers);
  const rl = await checkRateLimit(`viewing-manage:${ip}`, 20, 3600);
  if (!rl.allowed) {
    return NextResponse.json(
      { ok: false, error: 'rate_limited', retryAfter: rl.retryAfter },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
    );
  }
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'invalid_json' }, { status: 400 });
  }
  if (!Body.safeParse(json).success) {
    return NextResponse.json(
      { ok: false, error: 'invalid_action' },
      { status: 400 },
    );
  }

  const result = await db.transaction(async (tx) =>
    cancelViewingByBuyerToken({
      token,
      executor: tx,
      onCancelled: async (viewing, executor) => {
        const [profile] = await tx
          .select({
            timezone: agentProfile.timezone,
            displayName: agentProfile.displayName,
          })
          .from(agentProfile)
          .where(eq(agentProfile.userId, viewing.userId))
          .limit(1);
        const [owner] = await tx
          .select({ locale: users.locale, email: users.email })
          .from(users)
          .where(eq(users.id, viewing.userId))
          .limit(1);
        const [listing] = viewing.listingId
          ? await tx
              .select()
              .from(listings)
              .where(eq(listings.id, viewing.listingId))
              .limit(1)
          : [];
        const [convo] = viewing.conversationId
          ? await tx
              .select({ buyerLocale: conversations.buyerLocale })
              .from(conversations)
              .where(eq(conversations.id, viewing.conversationId))
              .limit(1)
          : [{ buyerLocale: null as string | null }];
        const agentLocale = pickLeadLocale(owner?.locale);
        // Buyer-facing acknowledgement (reason 'buyer' so the copy does not
        // claim the listing is gone) plus an agent email so they do not travel
        // to a visit nobody is coming to. Its .ics removes the calendar event.
        await insertOutbox(executor, {
          topic: 'viewing-notification',
          dedupeKey: `viewing-decision_${viewing.id}_cancelled`,
          payload: {
            notification: {
              kind: 'buyer_decision',
              userId: viewing.userId,
              viewingId: viewing.id,
              buyerJid: viewing.buyerJid,
              conversationId: viewing.conversationId,
              listingId: viewing.listingId,
              decision: 'cancelled',
              cancelReason: 'buyer',
              startAtIso: viewing.startAt.toISOString(),
              listingLabel: listing
                ? viewingLabelForBuyer(
                    listing,
                    false,
                    convo?.buyerLocale ?? owner?.locale,
                  )
                : null,
              agentTimezone: profile?.timezone ?? null,
              locale: owner?.locale ?? null,
              buyerLocale: convo?.buyerLocale ?? null,
            },
            ...(owner?.email
              ? {
                  email: {
                    to: owner.email,
                    agentDisplayName: profile?.displayName?.trim() || 'there',
                    agentLocale,
                    buyerName:
                      viewing.buyerName?.trim() || FALLBACK_BUYER[agentLocale],
                    whenText: new Intl.DateTimeFormat(agentLocale, {
                      timeZone: profile?.timezone ?? 'UTC',
                      weekday: 'short',
                      day: 'numeric',
                      month: 'short',
                      hour: '2-digit',
                      minute: '2-digit',
                      hour12: false,
                    }).format(viewing.startAt),
                    listingLabel: listing?.addressPublicPart || null,
                    inboxHref: viewingLink(
                      env.APP_URL,
                      agentLocale,
                      viewing.startAt,
                    ),
                    calendar: {
                      viewingId: viewing.id,
                      startAtIso: viewing.startAt.toISOString(),
                      endAtIso: viewing.endAt.toISOString(),
                      method: 'CANCEL',
                      sequence: 1,
                    },
                  },
                  emailDelivery: {
                    state: 'pending',
                    idempotencyKey: `viewing-cancel-ics_${viewing.id}`,
                  },
                }
              : {}),
          },
        });
        await insertOutbox(executor, {
          topic: 'viewing-reminder-cancel',
          dedupeKey: `viewing-reminder-cancel_${viewing.id}`,
          payload: { viewingId: viewing.id },
        });
        // Same as the authenticated agent cancel path: a crash must not leave
        // the Google/ICS event on the calendar after the buyer cancelled.
        await insertOutbox(executor, {
          topic: 'calendar-event-sync',
          dedupeKey: `calendar-event-sync_${viewing.id}_cancelled`,
          payload: { viewingId: viewing.id },
        });
      },
    }),
  );
  if (!result) {
    return NextResponse.json({ ok: false, error: 'not_found' }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}

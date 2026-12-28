import { getInstanceConfig } from '@/lib/instance-config';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { and, desc, eq, sql } from 'drizzle-orm';
import {
  agentProfile,
  conversations,
  db,
  listings,
  messages,
} from '@reeltor/db';
import { fillNames, isChatLocale } from '@reeltor/conversation';
import {
  excludeSamplesAndDrafts,
  knownMarket,
  promoteWebChatConversation,
} from '@reeltor/listings';
import { getMessages } from '@reeltor/i18n';
import { notifyLeadArrived } from '@reeltor/storage-notify/notify';
import { checkRateLimit, clientIpFromHeaders } from '@/lib/rate-limit';
import {
  capturedPhone,
  maybeNotifyEscalation,
} from '@/lib/listing-chat-agent-alert';
import { maybeCelebrateFirstLead, pickLeadLocale } from '@/lib/first-lead';
import { normalizePhoneE164 } from '@/lib/normalize-phone';
import { loadThreadAgent } from '@/lib/thread-agent';
import { chatToCatalogLocale, pageToChatLocale } from '@/lib/chat-locale';
import { env } from '@/env';

// In-chat contact capture: the capture card posts name + WhatsApp here so the
// buyer's pending question travels to the agent WITHOUT the buyer retyping it
// on WhatsApp. Promotes the anonymous conversation to a visible lead, emails
// the agent with the last buyer message, and returns a localized confirmation
// the widget renders as an AI bubble (the chat stays usable afterwards).
export const runtime = 'nodejs';

const bodySchema = z.object({
  sessionId: z.string().guid(),
  listingId: z.string().guid().optional(),
  listingSlug: z.string().min(1).max(200),
  name: z.string().trim().min(1).max(120),
  phone: z.string().trim().min(6).max(40),
  // Page locale the buyer is reading; the confirmation is written in it.
  locale: z.string().max(10).optional(),
  // Honeypot: a hidden field no human can see or fill. Bots that blindly
  // populate every input trip it. This is the contact-form spam defense the
  // Turnstile module already documents (every listing-chat turn is
  // Turnstile-gated, so every conversation this endpoint can promote already
  // passed the challenge; the honeypot + per-IP rate limit are the secondary
  // defenses at the capture step). See lib/turnstile.ts.
  hp: z.string().max(200).optional(),
});

export async function POST(req: NextRequest) {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'bad_request' }, { status: 400 });
  }
  const { sessionId, listingSlug, name, phone, hp } = parsed.data;

  // Honeypot tripped → a bot. Answer 200 so it believes the submission worked,
  // but promote nothing, persist nothing, and email no one. Cheapest possible
  // check: short-circuit before touching Redis or the database.
  if (hp && hp.trim().length > 0) {
    console.warn('[listing-chat/contact] honeypot tripped; dropping silently');
    return NextResponse.json({ ok: true });
  }

  const ip = clientIpFromHeaders(req.headers);
  const rl = await checkRateLimit(`listing-chat-contact:${ip}`, 5, 60);
  if (!rl.allowed) {
    return NextResponse.json({ error: 'rate_limited' }, { status: 429 });
  }

  const [row] = await db
    .select({
      listingId: listings.id,
      listingUserId: listings.userId,
      listingOrgId: listings.orgId,
      listingMarket: listings.market,
      agentMarket: agentProfile.market,
    })
    .from(listings)
    .innerJoin(agentProfile, eq(agentProfile.userId, listings.userId))
    .where(
      and(
        parsed.data.listingId
          ? eq(listings.id, parsed.data.listingId)
          : eq(listings.publicSlug, listingSlug),
        // Mirror the chat endpoint's sample-exclusion gate: a sample (fixture)
        // listing must never spawn a real lead or agent email. A miss is a
        // benign not_found — promote nothing. Demo listings are excluded here
        // too because excludeSamplesAndDrafts also checks is_demo=false.
        excludeSamplesAndDrafts(listings),
      ),
    );
  if (!row) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  // Look the conversation up — never create one here. A contact submission
  // only makes sense for a session that already chatted (the capture card is
  // unreachable otherwise), so a miss is a stale/forged session.
  const [conv] = await db
    .select({
      id: conversations.id,
      userId: conversations.userId,
      listingId: conversations.listingId,
      mode: conversations.mode,
      buyerLocale: conversations.buyerLocale,
    })
    .from(conversations)
    .where(
      and(
        eq(conversations.listingId, row.listingId),
        // In a team a teammate may have this thread by now.
        row.listingOrgId === null
          ? and(
              eq(conversations.userId, row.listingUserId),
              sql`${conversations.orgId} IS NULL`,
            )
          : eq(conversations.orgId, row.listingOrgId),
        eq(conversations.buyerJid, `web:${sessionId}`),
      ),
    )
    .limit(1);
  if (!conv) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  // Opt-out is terminal + durable across the workspace: an opted-out
  // conversation must NEVER be promoted to a lead or trigger an agent email.
  // The chat route persists mode='opted_out' on a typed STOP (before any
  // credit/cap gate); this guard stops a stale/forged capture-card POST from
  // resurrecting that conversation as a contactable lead. Answer 200 so the
  // widget shows a benign confirmation, but promote nothing and email no one.
  if (conv.mode === 'opted_out') {
    return NextResponse.json({ ok: true, optedOut: true });
  }

  // A promotable conversation must have a real (Turnstile-passed) inbound turn.
  // A bare conversation with no messages can only exist via abuse — refuse it.
  const [{ count: inboundCount }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(messages)
    .where(
      and(eq(messages.conversationId, conv.id), eq(messages.direction, 'in')),
    );
  if (inboundCount === 0) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  const phoneE164 = normalizePhoneE164(
    phone,
    knownMarket(row.listingMarket, row.agentMarket),
  );
  if (!phoneE164) {
    return NextResponse.json({ error: 'invalid_phone' }, { status: 400 });
  }

  const agent = await loadThreadAgent(conv.userId);
  const previousPhone = await capturedPhone(conv.id);
  const promotion = await promoteWebChatConversation({
    conversationId: conv.id,
    name,
    phoneE164,
    replacePhone: true,
  });

  const [lastInbound] = await db
    .select({ bodyText: messages.bodyText })
    .from(messages)
    .where(
      and(eq(messages.conversationId, conv.id), eq(messages.direction, 'in')),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);

  const [lastAnswer] = await db
    .select({ aiMeta: messages.aiMeta })
    .from(messages)
    .where(and(eq(messages.conversationId, conv.id), eq(messages.direction, 'out')))
    .orderBy(desc(messages.createdAt))
    .limit(1);
  const justBooked = (lastAnswer?.aiMeta as { booked?: boolean } | null)?.booked === true;

  const buyerLocale = isChatLocale(conv.buyerLocale)
    ? conv.buyerLocale
    : pageToChatLocale(parsed.data.locale);
  const chatLocale = buyerLocale ?? 'es';
  const { ai } = getMessages(chatToCatalogLocale(chatLocale));
  const answersHere =
    agent.webChatAiEnabled && (await getInstanceConfig()).capabilities.ai;
  const ackText = fillNames(
    answersHere ? ai.webContactAck : ai.webContactAckAiOff,
    { agent: agent.displayName },
  );

  // Persist the confirmation so the thread the agent opens shows what the
  // buyer was told. Canned text, no LLM call — no message credit is spent.
  const now = new Date();
  await db.insert(messages).values([
    // The details as the buyer typed them: the agent needs them in the thread
    // even when the lead belongs to a teammate or the number was corrected.
    {
      conversationId: conv.id,
      direction: 'in',
      senderJid: `web:${sessionId}`,
      bodyText: `${name} · ${phoneE164}`,
      aiMeta: { source: 'web_chat', contactCapture: true, phoneE164 },
      createdAt: now,
    },
    {
      conversationId: conv.id,
      direction: 'out',
      senderJid: null,
      bodyText: ackText,
      aiMeta: {
        source: 'web_chat',
        contactCapture: true,
        // A booked visit waits in the agenda, not for a reply.
        ...(!justBooked && { passedOn: true }),
      },
      createdAt: new Date(now.getTime() + 1),
    },
  ]);
  await db
    .update(conversations)
    .set({
      lastMessageAt: new Date(),
      ...(buyerLocale ? { buyerLocale } : {}),
      // For the reminder about a question left open.
      ...(!justBooked && {
        lastEscalatedAt: now,
        escalationPingCount: 0,
        escalationLastPingAt: null,
      }),
    })
    .where(eq(conversations.id, conv.id));

  // The FIRST promotion notifies, then only a changed number (idempotent
  // retries stay quiet). The
  // email carries the buyer's last actual question so the agent can answer it
  // straight from WhatsApp without asking "what did you want to know?".
  if (promotion.promoted) {
    // PUB-05: agent email locale is users.locale, not languages[0].
    const threadLocale = pickLeadLocale(agent.locale);
    try {
      await notifyLeadArrived({
        to: agent.email,
        agentDisplayName: agent.displayName,
        agentLocale: threadLocale,
        buyerName: name,
        bodyPreview: lastInbound?.bodyText ?? '',
        threadHref: `${env.APP_URL}/${threadLocale}/app/inbox/${conv.id}`,
      });
    } catch (err) {
      console.warn('[listing-chat/contact] notifyLeadArrived failed', err);
    }

    await maybeCelebrateFirstLead({
      userId: conv.userId,
      listingId: conv.listingId,
      buyerName: name,
      locale: threadLocale,
    });
  } else if (previousPhone !== phoneE164) {
    const threadLocale = pickLeadLocale(agent.locale);
    await maybeNotifyEscalation({
      agentUserId: agent.userId,
      conversationId: conv.id,
      to: agent.email,
      agentDisplayName: agent.displayName,
      agentLocale: threadLocale,
      buyerName: name,
      said: null,
      note: `${name} · ${phoneE164}`,
      inboxHref: `${env.APP_URL}/${threadLocale}/app/inbox/${conv.id}`,
      phoneChanged: true,
    });
  }

  return NextResponse.json({ ok: true, reply: ackText });
}

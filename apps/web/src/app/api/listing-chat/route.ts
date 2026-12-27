import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { and, desc, eq, sql } from "drizzle-orm";
import {
  AssignedRecordCollisionError,
  agentProfile,
  conversations,
  db,
  insertOutbox,
  listings,
  leads,
  messages,
  users,
} from "@reeltor/db";
import * as Sentry from "@sentry/nextjs";
import {
  detectLocale,
  detectOptOut,
  detectOptOutLocale,
  detectViewingIntent,
  extractContact,
  shouldDeferViewingShortCircuit,
  handleInbound,
  isChatLocale,
  isLocalBaseUrl,
  isOpenRouterBaseUrl,
  OpenAiCompatibleClient,
  OpenRouterClient,
  resolveLlmConfigAsync,
  type ChatLocale,
  type HistoryEntry,
  type LlmClient,
} from "@reeltor/conversation";
import {
  computeOpenSlots,
  decideViewingPolicy,
  getOrCreateSchedulingSettings,
  requestViewing,
} from "@reeltor/scheduling";
import {
  ensureWebChatConversation,
  listPublicListingPhotosById,
  promoteWebChatConversation,
  isPubliclyServeable,
  projectPublic,
  publicListingTitle,
} from "@reeltor/listings";
import { publicDownload } from "@reeltor/storage-notify/r2";
import { getMessages } from "@reeltor/i18n";
import { appLink, notifyEscalation, notifyLeadArrived } from "@reeltor/storage-notify/notify";
import { e164ToJid } from "@/lib/viewing-conversation";
import {
  listingChatHoldNotifyIntent,
  listingChatNoSlotsEscalation,
} from "./viewing-notify";
import { checkRateLimit, clientIpFromHeaders } from "@/lib/rate-limit";
import { verifyCaptcha } from "@/lib/captcha";
import {
  CHAT_CREDENTIAL_COOKIE,
  CHAT_CREDENTIAL_TTL_S,
  issueChatCredential,
  readChatCredentialCookie,
  verifyChatCredential,
} from "@/lib/listing-chat-credential";
import { maybeCelebrateFirstLead, pickLeadLocale } from "@/lib/first-lead";
import { chatToCatalogLocale } from "@/lib/chat-locale";
import { normalizePhoneE164 } from "@/lib/normalize-phone";
import { env } from "@/env";

// Matches the runtime convention of every other DB-using route in this app:
// the DB client + @reeltor/pipeline/notify need Node APIs, not the Edge runtime.
export const runtime = "nodejs";

const MAX_AI_REPLIES_PER_SESSION = 8;
const MAX_CHAT_PHOTOS = 6;

// Minimum number of BILLED AI replies a session must have produced before an
// escalate/error decision is allowed to surface the terminal "leave your
// WhatsApp" capture card to an anonymous buyer. Below this floor an escalate
// instead gets the friendly in-chat ack (the composer stays open) so a single
// "hi" can never trip the capture form on turn 1 — don't ask for WhatsApp until
// a real Q&A has happened.
const CAPTURE_MIN_AI_REPLIES = 2;

// Second rate-limit dimension, keyed on the BILLED AGENT (not the client IP).
// This route is PUBLIC and every AI reply spends the listing owner's paid
// message credits + burns OpenRouter COGS. The per-IP limit and the
// per-session reply cap are both client-bypassable — an attacker can rotate
// source IPs and mint fresh sessionId UUIDs (each a new conversation with
// aiReplies reset to 0) to drain a specific agent's balance. This ceiling
// bounds total paid AI turns per agent per hour regardless of how the traffic
// is spread across IPs/sessions. 20/hour is still above realistic single-listing
// buyer traffic (the per-session cap is 8 replies, so 20/hr ≈ 2–3 distinct
// buyers fully exhausting their sessions in one hour on one listing) yet far
// below an abuse flood. Kept ALONGSIDE the per-IP + per-session limits as
// defense in depth. (B0/H1: was 120/hr → 2,880 paid turns/day.)
const AGENT_AI_RL_LIMIT = 20;
const AGENT_AI_RL_WINDOW_S = 3600;

// Escalation-email ceilings (B0). sessionId is client-supplied, so the
// per-session AI budget alone cannot bound notifyEscalation — an attacker
// mints a fresh UUID each turn. Bound emails on two independent axes:
//   1. per (agent, conversation) ≈ 1/hour — protects a single thread's inbox
//   2. per agent ≈ 10/day — so sessionId rotation cannot multiply sends
// Daily is kept BELOW AGENT_AI_RL_LIMIT so a rotation flood trips the email
// gate before (or alongside) the paid-AI gate. Suppressed questions stay in
// the conversation transcript; the next allowed email's summaryText is the
// latest buyer message (digest via the inbox thread, not a second email).
const AGENT_ESCALATION_EMAIL_DAILY = 10;
const AGENT_ESCALATION_EMAIL_DAILY_WINDOW_S = 86400;
const ESCALATION_EMAIL_PER_CONV = 1;
const ESCALATION_EMAIL_PER_CONV_WINDOW_S = 3600;

// Global daily ceiling on demo on-page-chat AI turns across ALL prospects — the
// kill-switch that bounds demo COGS (the demo account has no credits to gate on,
// like the WhatsApp demo number). ~250/day ≈ 30 full 8-reply demo sessions.
const WEB_DEMO_GLOBAL_DAILY = 250;

// WC-c (L18): per-conversation serialization. Unlike the wa-runner engine
// (which chains turns per buyer via its buyerMutex), this PUBLIC route is
// otherwise unserialized: N concurrent POSTs with the SAME sessionId all read
// the same pre-spend aiReplies count and balance, all pass the per-session cap
// + last-credit gate, and all fire a paid LLM turn — overshooting the cap of 8
// and (because the post-send spend failure is deliberately swallowed) leaking a
// few unbilled AI turns. This in-process mutex chains the cap-read → LLM →
// spend section per conversation so they run strictly in order, mirroring the
// engine's buyerMutex. Cross-process last-credit double-spend is independently
// prevented by the per-(user,kind) advisory lock inside db.spend (W0.2): the
// second spend of a last credit re-reads balance=0 under the lock and throws,
// so even across replicas no extra credit is ever debited.
//
// Module-scoped so it persists across requests for the lifetime of the server
// process (Next route modules are evaluated once).
const tails = new Map<string, Promise<unknown>>();
function runSerializedPerConversation<T>(
  key: string,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = tails.get(key) ?? Promise.resolve();
  // Run fn after prev settles (resolve OR reject) so one turn's failure never
  // wedges the next turn for the same conversation.
  const result = prev.then(fn, fn);
  const tail = result.then(
    () => undefined,
    () => undefined,
  );
  tails.set(key, tail);
  // Drop the entry once this is the last queued work so the map can't grow
  // without bound across many distinct conversations.
  void tail.finally(() => {
    if (tails.get(key) === tail) tails.delete(key);
  });
  return result;
}

const bodySchema = z.object({
  sessionId: z.string().guid(),
  listingId: z.string().guid().optional(),
  listingSlug: z.string().min(1).max(200),
  message: z.string().trim().min(1).max(1000),
  turnstileToken: z.string().optional(),
  captchaToken: z.string().optional(),
  // The app locale of the page the buyer is reading ('es-AR' | 'en' | 'pt-BR').
  // Optional (older clients omit it) and used only as the reply-language prior
  // when a message scores zero in the detector — see pageToChatLocale.
  locale: z.string().max(10).optional(),
});

/**
 * Map the page's app locale to the short ChatLocale used for replies. This is
 * the buyer's READING language and the single most reliable prior we have for a
 * short/ambiguous turn: without it, a zero-scoring message (e.g. a plain "como
 * estas" — no accents, no signal words) falls through detectLocale to the 'en'
 * default even on a Spanish page. Returns undefined for an unknown/absent value
 * so detectLocale's own priors still apply.
 */
export function pageToChatLocale(
  locale: string | undefined,
): ChatLocale | undefined {
  if (!locale) return undefined;
  if (locale.startsWith("pt")) return "pt";
  if (locale.startsWith("en")) return "en";
  if (locale.startsWith("es")) return "es";
  return undefined;
}

// Cheap pre-filter for the contact extractor: an LLM extraction is only worth
// running on a turn whose buyer message plausibly carries a contact detail.
// extractContact requires the phone subscriber digits to appear in a
// buyer-authored turn (anti-hallucination), so a turn with neither a phone-like
// run of digits NOR an email pattern cannot yield a contact — skipping it avoids
// a needless billed LLM call on every pendingContact turn on a growing
// transcript. (A name-only "Soy Ana" turn legitimately yields no phone, so it
// never promotes either way.)
const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
// 6+ digits, allowing the spaces/dashes/parens/+ buyers type in a number.
const PHONE_LIKE_RE = /(?:\+?\d[\s().-]*){6,}/;
function mightContainContact(text: string): boolean {
  return EMAIL_RE.test(text) || PHONE_LIKE_RE.test(text);
}

function extractPhoneCandidate(
  text: string,
  market?: string | null,
): string | null {
  const globalPhoneRe = new RegExp(PHONE_LIKE_RE.source, "g");
  for (const match of text.matchAll(globalPhoneRe)) {
    const candidate = match[0];
    // Require 8+ digits so 6-digit prices (e.g. "250000") are not treated as
    // phone numbers, while matching local 8-digit landlines and full mobiles.
    if (candidate.replace(/\D/g, "").length < 8) continue;
    const normalized = normalizePhoneE164(candidate, market);
    if (normalized) return normalized;
  }
  return null;
}

interface ListingChatPhoto {
  id: string;
  url: string;
  alt: string;
  caption: string | null;
  roomTag: string | null;
  isAiEnhanced: boolean;
}

function photoFallbackText(locale: ChatLocale): string {
  return getMessages(chatToCatalogLocale(locale)).ai.webPhotoFallback;
}

function firstContactReply(
  body: string,
  agentName: string,
  locale: ChatLocale,
): string {
  const ai = getMessages(chatToCatalogLocale(locale)).ai;
  return `${ai.firstContact.identify.replace("{agent}", agentName)}\n\n${body}\n\n${ai.firstContact.optOutHint}`;
}

async function loadChatPhotos(input: {
  listingId: string;
  listingSlug: string;
  titleFallback: string;
}): Promise<ListingChatPhoto[]> {
  let rawPhotos: Awaited<ReturnType<typeof listPublicListingPhotosById>>;
  try {
    rawPhotos = await listPublicListingPhotosById(input.listingId);
  } catch (err) {
    console.warn("[listing-chat] failed to load public listing photos", err);
    return [];
  }

  const resolved = await Promise.all(
    rawPhotos.slice(0, MAX_CHAT_PHOTOS).map(async (p, index) => {
      try {
        return {
          id: p.id,
          url: await publicDownload(p.r2Key, 3600),
          alt: p.caption ?? `${input.titleFallback} photo ${index + 1}`,
          caption: p.caption,
          roomTag: p.roomTag,
          isAiEnhanced: p.isAiEnhanced,
        } satisfies ListingChatPhoto;
      } catch (err) {
        console.warn("[listing-chat] failed to resolve listing photo URL", {
          listingSlug: input.listingSlug,
          photoId: p.id,
          err,
        });
        return null;
      }
    }),
  );

  return resolved.filter((p): p is ListingChatPhoto => p !== null);
}

/**
 * Flash-default + Pro-on-escalation (PRICING.md §5), mirroring wa-runner's
 * makeLlm(). The cheap model (Flash) answers every turn; the stronger model
 * (Pro) is consulted by handleInbound ONLY when Flash is uncertain. Running Pro
 * on every web turn (the pre-fix default — `new OpenRouterClient({apiKey})` with
 * NO model arg defaults to google/gemini-2.5-pro and NO escalationLlm was wired)
 * costs ~3x the intended per-reply COGS. Override either tier via
 * OPENROUTER_CHAT_MODEL / OPENROUTER_ESCALATION_MODEL; set them equal to disable
 * the escalation tier.
 */
interface ChatLlms {
  /** Cheap tier: answers every turn + does the contact extraction. */
  primary: LlmClient;
  /** Stronger tier: consulted only on a soft miss. Omit to disable tiering. */
  escalation?: LlmClient;
}

/**
 * Resolve the two model tiers from env. Pure + exported so a unit test can
 * assert the cost-correct defaults (Flash primary, Pro escalation) without
 * instantiating a network client.
 */
export function resolveChatModels(): {
  primaryModel: string;
  escalationModel: string;
} {
  return {
    primaryModel:
      process.env.OPENROUTER_CHAT_MODEL ?? "google/gemini-2.5-flash",
    escalationModel:
      process.env.OPENROUTER_ESCALATION_MODEL ?? "google/gemini-2.5-pro",
  };
}

let testLlmFactory: (() => ChatLlms | null) | null = null;

async function resolveListingChatLlms(): Promise<ChatLlms | null> {
  if (testLlmFactory) return testLlmFactory();

  const resolved = await resolveLlmConfigAsync("chat");
  const configured =
    resolved.apiKey.length > 0 ||
    (resolved.baseUrl.length > 0 && isLocalBaseUrl(resolved.baseUrl));
  if (!configured) return null;

  if (isOpenRouterBaseUrl(resolved.baseUrl) && resolved.apiKey) {
    const { primaryModel, escalationModel } = resolveChatModels();
    const effectivePrimary =
      resolved.model || primaryModel;
    return {
      primary: new OpenRouterClient({
        apiKey: resolved.apiKey,
        model: effectivePrimary,
        jsonMode: resolved.jsonMode,
        fallbackModels: [
          process.env.OPENROUTER_FALLBACK_MODEL ?? "google/gemini-2.5-flash-lite",
        ],
      }),
      escalation:
        escalationModel && escalationModel !== effectivePrimary
          ? new OpenRouterClient({
              apiKey: resolved.apiKey,
              model: escalationModel,
              jsonMode: resolved.jsonMode,
            })
          : undefined,
    };
  }

  return {
    primary: new OpenAiCompatibleClient({
      baseUrl: resolved.baseUrl,
      apiKey: resolved.apiKey,
      model: resolved.model,
      jsonMode: resolved.jsonMode,
    }),
  };
}

// Test seam. Accepts either the new {primary, escalation} shape OR a bare
// LlmClient (back-compat: most existing tests inject a single FakeLlmClient);
// a bare client is adapted into {primary}.
export function __setLlmFactoryForTests(f: () => ChatLlms | LlmClient | null) {
  testLlmFactory = () => {
    const v = f();
    if (!v) return null;
    return "primary" in v ? v : { primary: v };
  };
}

async function loadHistory(conversationId: string): Promise<HistoryEntry[]> {
  const rows = await db
    .select({
      direction: messages.direction,
      bodyText: messages.bodyText,
    })
    .from(messages)
    .where(eq(messages.conversationId, conversationId))
    .orderBy(desc(messages.createdAt))
    .limit(40);
  return rows
    .slice()
    .reverse()
    .filter((m) => m.bodyText)
    .map((m) => ({
      who: m.direction === "in" ? ("buyer" as const) : ("ai" as const),
      text: m.bodyText!,
    }));
}

// captureReason tells the widget whether the composer can come back:
// 'escalated' = this one question went to the agent, keep chatting is fine;
// 'limit' = the AI is done for this session (cap/credits/no LLM), so the
// card is terminal.
const capture = (
  reason: "limit" | "escalated" = "limit",
  extra: Record<string, unknown> = {},
) => NextResponse.json({ capture: true, captureReason: reason, ...extra });

/**
 * B0: gate notifyEscalation behind per-conversation hourly + per-agent daily
 * ceilings. checkRateLimit increments on every call, so we check the tighter
 * per-conversation key FIRST — a suppressed re-escalate does not burn a daily
 * slot. Suppressed questions remain in the conversation transcript for the
 * agent to read when they open the (single) escalation email's inbox link.
 */
async function maybeNotifyEscalation(args: {
  agentUserId: string;
  conversationId: string;
  to: string;
  agentDisplayName: string;
  /** Catalog locale — same union notifyEscalation / LeadArrivedLocale accept. */
  agentLocale: 'en' | 'es-AR' | 'pt-BR';
  buyerName: string | null;
  summaryText: string;
  inboxHref: string;
}): Promise<boolean> {
  const perConv = await checkRateLimit(
    `listing-chat-escalation:${args.agentUserId}:${args.conversationId}`,
    ESCALATION_EMAIL_PER_CONV,
    ESCALATION_EMAIL_PER_CONV_WINDOW_S,
  );
  if (!perConv.allowed) return false;

  const daily = await checkRateLimit(
    `listing-chat-escalation-daily:${args.agentUserId}`,
    AGENT_ESCALATION_EMAIL_DAILY,
    AGENT_ESCALATION_EMAIL_DAILY_WINDOW_S,
  );
  if (!daily.allowed) return false;

  try {
    await notifyEscalation({
      to: args.to,
      agentDisplayName: args.agentDisplayName,
      agentLocale: args.agentLocale,
      buyerName: args.buyerName,
      summaryText: args.summaryText,
      inboxHref: args.inboxHref,
    });
    return true;
  } catch (err) {
    console.warn("[listing-chat] notifyEscalation failed", err);
    return false;
  }
}

/**
 * Set by the handler when a Turnstile solve should mint a fresh session
 * credential; the POST wrapper below turns it into a Set-Cookie. Threading it
 * out-of-band keeps all ~15 response sites in the handler untouched.
 */
interface PendingChatCookie {
  credential?: string;
}

export async function POST(req: NextRequest) {
  const pending: PendingChatCookie = {};
  const res = await handleChatPost(req, pending);
  if (pending.credential) {
    res.cookies.set(CHAT_CREDENTIAL_COOKIE, pending.credential, {
      httpOnly: true,
      sameSite: "lax",
      secure: env.APP_URL.startsWith("https"),
      // The app is never framed (CSP frame-ancestors 'none'), so 'lax' is safe;
      // scoping the path keeps the credential off every other route.
      path: "/api/listing-chat",
      maxAge: CHAT_CREDENTIAL_TTL_S,
    });
  }
  return res;
}

async function handleChatPost(req: NextRequest, pending: PendingChatCookie) {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const { sessionId, listingSlug, message, turnstileToken, captchaToken } = parsed.data;
  // Reply-language prior from the page the buyer is reading. Falls back through
  // detectLocale's own priors (conversation locale, then 'en') when absent.
  const pageLocale = pageToChatLocale(parsed.data.locale);

  const ip = clientIpFromHeaders(req.headers);
  const rl = await checkRateLimit(`listing-chat:${ip}`, 10, 60);
  if (!rl.allowed) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }

  const [row] = await db
    .select({
      listing: listings,
      agent: agentProfile,
      agentEmail: users.email,
      agentLocale: users.locale,
      isDemo: users.isDemo,
    })
    .from(listings)
    .innerJoin(agentProfile, eq(agentProfile.userId, listings.userId))
    .innerJoin(users, eq(users.id, listings.userId))
    .where(
      and(
        // New widgets send the immutable listing id. The public-slug branch is
        // only for cached /p pages from before that contract shipped; unlike a
        // workspace slug, public_slug is globally unique in the database.
        parsed.data.listingId
          ? eq(listings.id, parsed.data.listingId)
          : eq(listings.publicSlug, listingSlug),
        // Active + non-sample. Demo listings (isDemo=true) ARE allowed here so
        // the /demo on-page chat reaches the real AI; the onboarding sample
        // (isSample=true) stays excluded — anyone who learns the random sample
        // slug could otherwise drain a real agent's credits + inject a fake lead.
        // A miss is a benign not_found — no conversation, no LLM, no spend.
        eq(listings.status, "active"),
        eq(listings.isPublished, true),
        eq(listings.isSample, false),
      ),
    );
  if (!row) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  const isDemo = row.isDemo === true;

  // H1: every turn must be behind Turnstile — the old turn-1-only check let a
  // single solved token buy MAX_AI_REPLIES_PER_SESSION billable replies, so a
  // CAPTCHA farm could drain a targeted agent's message credits after one solve.
  //
  // But Turnstile tokens are single-use, so "verify the token every turn" would
  // mean re-challenging the buyer before every message. Instead: solve once, and
  // carry a server-signed credential bound to (sessionId, listingId) for a short
  // window. Rotating sessionId — the only way to reset the per-session reply
  // budget — invalidates the credential, so one solve still buys at most one
  // budget. See lib/listing-chat-credential.ts.
  //
  // verifyCaptcha passes cleanly when CAPTCHA_PROVIDER=none (default).
  // Gate BEFORE ensureWebChatConversation so a failed challenge never leaves a
  // promotable artifact behind (same invariant as the old first-turn check).
  const credential = readChatCredentialCookie(req.headers.get("cookie"));
  if (!verifyChatCredential(credential, sessionId, row.listing.id)) {
    if (!(await verifyCaptcha(captchaToken ?? turnstileToken ?? ""))) {
      return NextResponse.json({ error: "captcha" }, { status: 403 });
    }
    pending.credential = issueChatCredential(sessionId, row.listing.id);
  }

  let conv;
  try {
    conv = await ensureWebChatConversation({
      agentUserId: row.listing.userId,
      listingId: row.listing.id,
      sessionId,
    });
  } catch (err) {
    if (err instanceof AssignedRecordCollisionError) {
      return NextResponse.json(
        { error: "contact_assigned_to_another_agent" },
        { status: 409 },
      );
    }
    throw err;
  }

  // Persist the inbound regardless of what happens next (lead trail). No
  // RETURNING — the row id is never used downstream.
  await db.insert(messages).values({
    conversationId: conv.id,
    direction: "in",
    senderJid: conv.buyerJid,
    bodyText: message,
    aiMeta: { source: "web_chat" },
  });

  // Opt-out is terminal + durable: once this web session has opted out, never
  // run the AI or charge again. The inbound above is kept for the trail.
  if (conv.mode === "opted_out") {
    return NextResponse.json({ optedOut: true, captured: false, remaining: 0 });
  }

  // FRESH opt-out: honor a typed STOP/BAJA/"no me contactes" on THIS turn BEFORE
  // the credit/cap gate below. Mirrors wa-runner engine.ts (the text-first
  // opt-out check that precedes the mode/cap gates). Without this, a buyer who
  // typed STOP while the agent had 0 message credits or after the 8-reply cap
  // hit the credit/cap short-circuit first and got the capture card — leaving
  // NO durable mode='opted_out' (a CAN-SPAM gap). The deterministic detector
  // runs with no LLM call and no spend; the inbound is already persisted above.
  if (detectOptOut(message)) {
    const optOutLocale: ChatLocale =
      detectOptOutLocale(message) ??
      detectLocale(message, {
        conversationLocale: isChatLocale(conv.buyerLocale)
          ? conv.buyerLocale
          : undefined,
        priorLocale: pageLocale,
      });
    const ackText = getMessages(chatToCatalogLocale(optOutLocale)).ai.optOutAck;
    await db.insert(messages).values({
      conversationId: conv.id,
      direction: "out",
      senderJid: null,
      bodyText: ackText,
      aiMeta: { source: "web_chat", optOut: true },
    });
    await db
      .update(conversations)
      .set({ mode: "opted_out", lastMessageAt: new Date() })
      .where(eq(conversations.id, conv.id));
    return NextResponse.json({
      reply: ackText,
      optedOut: true,
      captured: false,
      remaining: 0,
    });
  }

  // The agent took this thread over (any manual inbox reply does) or paused the
  // AI: stay silent instead of talking over the human, like the worker engine
  // does. The agent's own reply reaches the widget over the live stream.
  if (conv.mode === "taken_over" || conv.mode === "paused") {
    await db
      .update(conversations)
      .set({ lastMessageAt: new Date() })
      .where(eq(conversations.id, conv.id));
    return NextResponse.json({ captured: false, agentHandling: true });
  }

  // The AI is out of the picture (switched off, or this session's budget is
  // spent). An anonymous buyer gets the capture card; one who already left a
  // contact never sees that card again, so tell them and alert the agent instead
  // of leaving the message unanswered.
  const handOffToAgent = async () => {
    if (conv.pendingContact || isDemo) return capture();
    const locale = isChatLocale(conv.buyerLocale)
      ? conv.buyerLocale
      : detectLocale(message, { priorLocale: pageLocale });
    const ackText = getMessages(
      chatToCatalogLocale(locale),
    ).ai.webEscalatedAck.replace("{agent}", row.agent.displayName);
    await db.insert(messages).values({
      conversationId: conv.id,
      direction: "out",
      senderJid: null,
      bodyText: ackText,
      aiMeta: { source: "web_chat", escalated: true },
    });
    await db
      .update(conversations)
      .set({ lastMessageAt: new Date() })
      .where(eq(conversations.id, conv.id));
    const threadLocale = pickLeadLocale(row.agentLocale);
    await maybeNotifyEscalation({
      agentUserId: row.listing.userId,
      conversationId: conv.id,
      to: row.agentEmail,
      agentDisplayName: row.agent.displayName,
      agentLocale: threadLocale,
      buyerName: conv.buyerName,
      summaryText: message,
      inboxHref: `${env.APP_URL}/${threadLocale}/app/inbox/${conv.id}`,
    });
    return NextResponse.json({
      reply: ackText,
      escalated: true,
      captured: false,
      remaining: 0,
    });
  };

  // Per-agent switch: this agent turned the AI off for web-chat. Skip the model
  // entirely and drop straight to the WhatsApp-capture card — no LLM call, no
  // credit spent. The visitor leaves their number and the agent continues on
  // WhatsApp. The inbound message is already recorded above, so the question
  // still travels to the agent on capture.
  if (!row.agent.webChatAiEnabled) {
    return handOffToAgent();
  }

  // WC-c: everything from the per-session cap recount through the credit spend
  // is serialized per conversation so concurrent turns for the same session can
  // never all read the same pre-spend count and overshoot the cap/balance gate.
  // The inbound persist + opt-out/AI-off short-circuits above are intentionally
  // OUTSIDE the lock (they don't read the budget and must always record the
  // trail). The closure returns the route's NextResponse.
  return runSerializedPerConversation(conv.id, async () => {
    // B0: count turns that actually ran the model (or a billed viewing short-
    // circuit), NOT "rows that spent a credit." The escalate / photoSend /
    // photoCaptionNoMedia branches all run handleInbound first and used to
    // escape this recount via the old "not escalated / not photo" exclusions —
    // pinning aiReplies at 0 so CAPTURE_MIN and the session cap never tripped.
    // Split the concepts: `llmCalled` answers "did this cost an LLM call?";
    // `escalated` still answers the ledger question (no credit spend). Legacy
    // rows lack `llmCalled` and simply do not count (fails open harmlessly on
    // ephemeral pre-fix sessions). Viewing replies never call the LLM but are
    // billed and still budgeted via their own flag.
    const [{ count: aiReplies }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, conv.id),
          eq(messages.direction, "out"),
          sql`${messages.aiMeta} ->> 'source' = 'web_chat'`,
          sql`(
            coalesce((${messages.aiMeta} ->> 'llmCalled')::boolean, false) = true
            OR coalesce((${messages.aiMeta} ->> 'viewing')::boolean, false) = true
          )`,
        ),
      );

    const llms = await resolveListingChatLlms();
    const llm = llms?.primary ?? null;
    if (aiReplies >= MAX_AI_REPLIES_PER_SESSION) {
      return handOffToAgent();
    }

    // Per-agent abuse ceiling: gate BEFORE any paid work (the viewing-policy
    // spend and the LLM call + spend both live below) but AFTER the no-op gate
    // above. checkRateLimit does redis.incr on every call, so this MUST only run
    // on turns that will actually spend — counting no-op turns (post-session-cap,
    // zero-balance, no-LLM) against the ceiling lets a single buyer fire enough
    // throwaway POSTs to trip the agent's hourly limit and 429 every other
    // legitimate buyer on ALL of that agent's listings (a self-inflicted DoS).
    // The per-IP limit above and the per-session cap above are client-bypassable
    // via IP/sessionId rotation; this bound is keyed on the billed agent so no
    // rotation strategy can push an agent past AGENT_AI_RL_LIMIT paid AI
    // turns/hour. The inbound message is already persisted for the lead trail; we
    // just refuse to do any billable AI work for a throttled agent. Mirrors the
    // per-IP 429 shape.
    // With no model configured there is no paid work to bound, so neither ceiling
    // applies: on the $0 stack they would 429 every buyer of a busy agent.
    if (llm && isDemo) {
      // Public AI chat on /demo is a credit-drain/DoS magnet like the WhatsApp
      // demo number. The per-IP limit + per-session cap above bound a single
      // abuser; this global daily kill-switch bounds TOTAL demo COGS. Trip → the
      // capture card (continue on WhatsApp), no LLM call. No per-agent key: the
      // demo owner has no credits, and a per-agent key would let one abuser 429
      // every demo visitor.
      const killSwitch = await checkRateLimit(
        "listing-chat-demo-global",
        WEB_DEMO_GLOBAL_DAILY,
        86400,
      );
      if (!killSwitch.allowed) return capture();
    } else if (llm) {
      const agentRl = await checkRateLimit(
        `listing-chat-agent:${row.listing.userId}`,
        AGENT_AI_RL_LIMIT,
        AGENT_AI_RL_WINDOW_S,
      );
      if (!agentRl.allowed) {
        return NextResponse.json({ error: "rate_limited" }, { status: 429 });
      }
    }

    // Deterministic viewing turns run BEFORE the LLM, mirroring wa-runner: a
    // buyer asking to visit gets the agent's real open slots (the availability
    // configured in the app), and a numbered reply books a tentative hold. Kept
    // behind the credits/cap gate above so viewing replies are budgeted like AI
    // replies.
    const chatLocale = isChatLocale(conv.buyerLocale)
      ? conv.buyerLocale
      : detectLocale(message, { priorLocale: pageLocale });
    let viewing: Awaited<ReturnType<typeof decideViewingPolicy>> = null;
    const offeredSlotsRef: {
      current: Array<{ startAt: string; endAt: string }> | null;
    } = { current: null };
    try {
      viewing = shouldDeferViewingShortCircuit(message)
        ? null
        : await decideViewingPolicy(
        {
          userId: row.listing.userId,
          buyerJid: conv.buyerJid,
          conversationId: conv.id,
          listingId: row.listing.id,
          text: message,
        },
        {
          locale: chatLocale,
          detectViewingIntent,
          detectOptOut,
          acceptsViewings: async () =>
            isPubliclyServeable(row.listing) &&
            Boolean(row.listing.acceptsViewings),
          timezone: async () => row.agent.timezone ?? "UTC",
          computeOpenSlots: (userId) =>
            computeOpenSlots(userId, {
              workspaceOrgId: row.listing.orgId,
            }),
          settings: (userId) => getOrCreateSchedulingSettings(userId),
          lastOfferedSlots: async (conversationId) => {
            if (!conversationId) return null;
            const [c] = await db
              .select({ offer: conversations.pendingViewingOffer })
              .from(conversations)
              .where(eq(conversations.id, conversationId))
              .limit(1);
            const offer = c?.offer as
              | {
                  slots?: { startAt: string; endAt: string }[];
                  offeredAt?: string;
                }
              | null
              | undefined;
            if (!offer?.slots?.length || !offer.offeredAt) return null;
            // Expire stale offers (older than 60 min) so a much-later stray
            // number can't book.
            if (
              Date.now() - new Date(offer.offeredAt).getTime() >
              60 * 60 * 1000
            )
              return null;
            return offer.slots;
          },
          rememberOffer: async (conversationId, slots) => {
            offeredSlotsRef.current = slots;
            if (!conversationId) return;
            await db
              .update(conversations)
              .set({
                pendingViewingOffer: {
                  slots,
                  offeredAt: new Date().toISOString(),
                },
              })
              .where(eq(conversations.id, conversationId));
          },
          requestViewing: async (a) => {
            const [lead] = await db
              .select({
                buyerJid: leads.buyerJid,
                preferences: leads.preferences,
              })
              .from(leads)
              .where(eq(leads.conversationId, conv.id))
              .limit(1);
            const leadPhone =
              lead &&
              typeof lead.preferences === "object" &&
              lead.preferences &&
              "phone" in lead.preferences &&
              typeof (lead.preferences as { phone?: unknown }).phone ===
                "string"
                ? (lead.preferences as { phone: string }).phone
                : null;
            const res = await requestViewing({
              userId: a.userId,
              listingId: a.listingId,
              conversationId: a.conversationId,
              buyerJid: a.buyerJid,
              buyerName: conv.buyerName,
              buyerWhatsappE164: leadPhone,
              startAt: a.startAt,
              endAt: a.endAt,
              // The chat lives on the public listing page; the source enum has
              // no dedicated web-chat value and adding one would be a migration
              // for a label.
              source: "public_page",
              holdExpiryHours: a.holdExpiryHours,
              // M13: honor the agent's travel buffer (the public booking route
              // already threads it; in-chat web bookings must too).
              bufferMin: a.bufferMin,
              onCreated: async (viewing, tx) => {
                const inboxUrl = appLink(
                  env.APP_URL,
                  row.agentLocale,
                  "/app/inbox",
                );
                const whenText = new Intl.DateTimeFormat(
                  row.agentLocale ?? undefined,
                  {
                    timeZone: row.agent.timezone ?? "UTC",
                    weekday: "short",
                    day: "numeric",
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                    hour12: false,
                  },
                ).format(a.startAt);
                const intent = listingChatHoldNotifyIntent({
                  viewingId: viewing.id,
                  userId: a.userId,
                  buyerName: conv.buyerName,
                  startAtIso: a.startAt.toISOString(),
                  endAtIso: a.endAt.toISOString(),
                  listingLabel:
                    row.listing.neighborhood ??
                    row.listing.addressPublicPart ??
                    row.listing.slug,
                  agentPersonalJid: row.agent.personalWhatsappE164
                    ? e164ToJid(row.agent.personalWhatsappE164)
                    : null,
                  inboxUrl,
                  agentTimezone: row.agent.timezone ?? null,
                  locale: row.agentLocale ?? null,
                  agentEmail: row.agentEmail,
                  agentDisplayName: row.agent.displayName,
                  agentLocale: pickLeadLocale(row.agentLocale),
                  whenText,
                });
                await insertOutbox(tx, intent);
              },
            });
            // Clear the pending offer after a successful book so a repeated
            // number can't double-book.
            if (res.ok && a.conversationId) {
              await db
                .update(conversations)
                .set({ pendingViewingOffer: null })
                .where(eq(conversations.id, a.conversationId));
            }
            return { ok: res.ok };
          },
        },
      );
    } catch (err) {
      // PIPE-10: do NOT fall through to a free LLM path after a booking-intent
      // failure — that silently drops the hold while still charging COGS. Surface
      // a short honest error so the buyer can retry / use the form, and log for ops.
      console.error("[listing-chat] viewing policy failed", {
        userId: row.listing.userId,
        conversationId: conv.id,
        listingId: row.listing.id,
        err,
      });
      // ChatLocale is short-form es|en|pt (not catalog es-AR / pt-BR).
      const bookingFailText =
        chatLocale === "es"
          ? "No pude reservar el horario ahora. Probá de nuevo o usá el botón de visita en la página."
          : chatLocale === "pt"
            ? "Não consegui reservar o horário agora. Tente de novo ou use o botão de visita na página."
            : "I couldn't book that slot just now. Please try again or use the viewing button on the page.";
      // Persist a short out so the composer stays coherent; no credit spend
      // (booking assist is free) and no LLM.
      const [outFail] = await db
        .insert(messages)
        .values({
          conversationId: conv.id,
          direction: "out",
          bodyText: bookingFailText,
          aiMeta: { source: "viewing_policy_error" },
        })
        .returning();
      return NextResponse.json({
        ok: true,
        reply: bookingFailText,
        messageId: outFail?.id ?? null,
        captured: false,
      });
    }
    if (viewing?.kind === "escalate" && !isDemo && row.agentEmail) {
      const mail = listingChatNoSlotsEscalation({
        to: row.agentEmail,
        agentDisplayName: row.agent.displayName,
        agentLocale: pickLeadLocale(row.agentLocale),
        buyerName: conv.buyerName,
        inboxHref: `${env.APP_URL}/${pickLeadLocale(row.agentLocale)}/app/inbox/${conv.id}`,
        listingLabel:
          row.listing.neighborhood ??
          row.listing.addressPublicPart ??
          row.listing.slug,
      });
      try {
        await maybeNotifyEscalation({
          agentUserId: row.listing.userId,
          conversationId: conv.id,
          ...mail,
        });
      } catch (err) {
        console.warn("[listing-chat] no-slots notifyEscalation failed", err);
      }
    }
    if (viewing) {
      // First-contact disclosure: the deterministic viewing short-circuit bypasses
      // handleInbound, so on the FIRST AI outbound of the thread it must carry the
      // self-ID + opt-out hint itself — mirroring the WhatsApp engine and the
      // LLM-answer path. The inbound for this turn is already persisted as 'in', so
      // "no prior 'out' message" means this is the first AI outbound. Inlined via
      // the same i18n keys the answer path uses (no wa-runner import).
      const [{ count: priorOut }] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(messages)
        .where(
          and(
            eq(messages.conversationId, conv.id),
            eq(messages.direction, "out"),
          ),
        );
      let viewingReply = viewing.text;
      if (priorOut === 0) {
        const ai = getMessages(chatToCatalogLocale(chatLocale)).ai;
        const disclosure = `${ai.firstContact.identify.replace(
          "{agent}",
          row.agent.displayName,
        )}\n${ai.firstContact.optOutHint}`;
        viewingReply = `${disclosure}\n\n${viewing.text}`;
      }
      await db
        .insert(messages)
        .values({
          conversationId: conv.id,
          direction: "out",
          senderJid: null,
          bodyText: viewingReply,
          aiMeta: { source: "web_chat", viewing: true },
        });
      await db
        .update(conversations)
        .set({ lastMessageAt: new Date() })
        .where(eq(conversations.id, conv.id));
      // A hold booked by an anonymous buyer is unconfirmable — the agent has no
      // way to reach them. Pair the booked reply with the capture card; the
      // hold expires on its own if they never identify.
      const needsContact =
        viewing.kind === "answer" &&
        viewing.booked === true &&
        conv.pendingContact;
      const capturedOfferedSlots = offeredSlotsRef.current;
      const offeredSlots =
        viewing.kind === "answer" &&
        viewing.booked !== true &&
        capturedOfferedSlots &&
        capturedOfferedSlots.length > 0
          ? capturedOfferedSlots.map((slot, idx) => ({
              index: idx + 1,
              startAt: slot.startAt,
              label: new Intl.DateTimeFormat(chatLocale, {
                timeZone: row.agent.timezone ?? "UTC",
                weekday: "short",
                day: "numeric",
                month: "short",
                hour: "2-digit",
                minute: "2-digit",
                hour12: false,
              }).format(new Date(slot.startAt)),
            }))
          : undefined;
      return NextResponse.json({
        reply: viewingReply,
        ...(offeredSlots ? { offeredSlots } : {}),
        ...(needsContact ? { capture: true, captureReason: "escalated" } : {}),
        captured: false,
        remaining: Math.max(0, MAX_AI_REPLIES_PER_SESSION - aiReplies - 1),
      });
    }

    const history = await loadHistory(conv.id);

    let action;
    try {
      action = await handleInbound({
        agentName: row.agent.displayName,
        agentBio: row.agent.bio ?? null,
        listing: row.listing,
        history,
        buyerName: conv.buyerName,
        buyerMessage: message,
        llm,
        // Flash-default + Pro-on-escalation: handleInbound consults the stronger
        // model ONLY on a soft miss (mirrors wa-runner). Without this the web chat
        // either ran Pro on every turn (old default) or never escalated to Pro.
        escalationLlm: llms?.escalation,
        channel: "web",
        // buyerLocale is a free-text column; narrow it to ChatLocale via the
        // package's own type guard rather than casting past the type contract.
        // Fall back to the page's locale (what the buyer is reading) so a
        // zero-scoring short turn replies in the page language, not English.
        conversationLocale: isChatLocale(conv.buyerLocale)
          ? conv.buyerLocale
          : pageLocale,
        // agentMarketLocale not available on agentProfile — omission is fine;
        // the handler falls back to conversationLocale which has the persisted
        // locale from prior turns.
        agentRentalRequirements: row.agent.rentalRequirements ?? null,
      });
    } catch {
      // LLM outage / handler error: not terminal for the session, so let the
      // widget offer "keep asking here" alongside the WhatsApp ask.
      return capture("escalated");
    }

    // Opt-out is honored on the web channel too: acknowledge, mark the
    // conversation terminal (durable — future turns short-circuit above), and do
    // NOT promote to a lead or charge. Mirrors the wa-runner engine opt_out path.
    if (action.kind === "opt_out") {
      const ackText = getMessages(chatToCatalogLocale(action.locale)).ai
        .optOutAck;
      await db.insert(messages).values({
        conversationId: conv.id,
        direction: "out",
        senderJid: null,
        bodyText: ackText,
        // handleInbound already ran (LLM COGS paid); mark for the session budget.
        // Terminal opt-out still spends no credit (ledger stays clean).
        aiMeta: { source: "web_chat", optOut: true, llmCalled: true },
      });
      await db
        .update(conversations)
        .set({ mode: "opted_out", lastMessageAt: new Date() })
        .where(eq(conversations.id, conv.id));
      return NextResponse.json({
        reply: ackText,
        optedOut: true,
        captured: false,
        remaining: 0,
      });
    }

    let photos: ListingChatPhoto[] = [];
    let finalReplyText: string | null = null;
    if (action.kind === "answer") {
      finalReplyText = action.text;
    }
    if (action.kind === "send_photos") {
      photos = await loadChatPhotos({
        listingId: row.listing.id,
        listingSlug: row.listing.slug,
        // Projected row: the raw one would put a location the agent hid into
        // the photo alt text.
        titleFallback: publicListingTitle(projectPublic(row.listing)),
      });
      const fallback = photoFallbackText(action.locale);
      finalReplyText =
        photos.length > 0
          ? action.caption
          : history.some((h) => h.who === "ai")
            ? fallback
            : firstContactReply(fallback, row.agent.displayName, action.locale);
    }
    if (!finalReplyText) {
      // The AI handed this question to the agent. Two cases get the friendly
      // in-chat ack (composer stays open) instead of the terminal capture card:
      //   1. An IDENTIFIED buyer (!conv.pendingContact) — the capture card would
      //      be nonsense ("leave your WhatsApp" — they already did).
      //   2. An anonymous buyer who hasn't engaged enough yet (aiReplies <
      //      CAPTURE_MIN_AI_REPLIES) — firing the capture form on a fresh session's
      //      first turn (a bare "hi" escalates with pendingContact still true) is
      //      premature and reads as a bait-and-switch. We wait for a real Q&A.
      // In both cases we still alert the agent with the actual question and keep
      // the conversation usable. Only an ENGAGED anonymous session (aiReplies >=
      // CAPTURE_MIN_AI_REPLIES) gets the capture('escalated') card below — the
      // lead-capture funnel proper.
      if (
        action.kind === "escalate" &&
        (!conv.pendingContact || aiReplies < CAPTURE_MIN_AI_REPLIES)
      ) {
        const ackText = getMessages(
          chatToCatalogLocale(action.locale),
        ).ai.webEscalatedAck.replace("{agent}", row.agent.displayName);
        // B0: the canned ack text is free of credit spend, but handleInbound
        // already ran above — mark llmCalled so the per-session budget counts
        // this turn. Keeping escalated for the ledger question (no spend).
        await db.insert(messages).values({
          conversationId: conv.id,
          direction: "out",
          senderJid: null,
          bodyText: ackText,
          aiMeta: { source: "web_chat", escalated: true, llmCalled: true },
        });
        await db
          .update(conversations)
          .set({ lastMessageAt: new Date() })
          .where(eq(conversations.id, conv.id));
        // PUB-05: agent email locale is users.locale, not languages[0].
        const threadLocale = pickLeadLocale(row.agentLocale);
        // Never email the demo account on a demo escalation — no human staffs the
        // demo inbox, and an escalation notification there is pure noise (mirrors
        // the !isDemo spend/notify guards elsewhere in this route).
        // B0: also throttle real agents — 1/hr per conversation + daily ceiling
        // per agent — so a mustEscalate loop (or sessionId rotation) cannot
        // flood Resend and torch magic-link deliverability platform-wide.
        if (!isDemo) {
          await maybeNotifyEscalation({
            agentUserId: row.listing.userId,
            conversationId: conv.id,
            to: row.agentEmail,
            agentDisplayName: row.agent.displayName,
            agentLocale: threadLocale,
            buyerName: conv.buyerName,
            summaryText: message,
            inboxHref: `${env.APP_URL}/${threadLocale}/app/inbox/${conv.id}`,
          });
        }
        return NextResponse.json({
          reply: ackText,
          escalated: true,
          captured: false,
          // This turn consumed a budget slot (llmCalled).
          remaining: Math.max(0, MAX_AI_REPLIES_PER_SESSION - aiReplies - 1),
        });
      }
      // Engaged anonymous escalate → capture card. Still record the LLM-costed
      // turn so a keep-chatting loop after the card cannot pin the budget.
      if (action.kind === "escalate") {
        const ackText = getMessages(
          chatToCatalogLocale(action.locale),
        ).ai.webEscalatedAck.replace("{agent}", row.agent.displayName);
        await db.insert(messages).values({
          conversationId: conv.id,
          direction: "out",
          senderJid: null,
          bodyText: ackText,
          aiMeta: { source: "web_chat", escalated: true, llmCalled: true },
        });
        await db
          .update(conversations)
          .set({ lastMessageAt: new Date() })
          .where(eq(conversations.id, conv.id));
      }
      return capture("escalated");
    }

    // Photo sends are media fulfillment, not a paid text-answer turn. When public
    // photos exist we return a structured photo strip to the widget; when they do
    // not, we replace the model's "here are photos" style caption with a truthful
    // gallery fallback. Either way, do not spend a message credit for this branch.
    const isBillableTurn = action.kind === "answer";

    const [outMsg] = await db
      .insert(messages)
      .values({
        conversationId: conv.id,
        direction: "out",
        senderJid: null,
        bodyText: finalReplyText,
        // B0: both answer and photo turns ran handleInbound — mark llmCalled so
        // the session budget counts them. photoSend / photoCaptionNoMedia still
        // mean "no credit spend" for the ledger; they no longer escape the
        // budget recount (the model already ran).
        aiMeta: isBillableTurn
          ? { source: "web_chat", llmCalled: true }
          : {
              source: "web_chat",
              llmCalled: true,
              photoSend: true,
              photoCount: photos.length,
              ...(photos.length === 0 ? { photoCaptionNoMedia: true } : {}),
            },
      })
      .returning();
    if (!outMsg) return capture("escalated");

    await db
      .update(conversations)
      .set({ lastMessageAt: new Date() })
      .where(eq(conversations.id, conv.id));

    let captured = false;
    let foundPhoneE164: string | null = null;
    // C2: only run contact extraction when (a) capture is still pending AND (b)
    // THIS buyer turn plausibly contains a contact detail. When an LLM is
    // configured we run the cheap primary extractor first and fall back to
    // deterministic regex extraction if no phone was returned; in zero-key
    // ($0 default) mode we run deterministic regex extraction directly so leads
    // typed in chat are never dropped.
    if (conv.pendingContact && mightContainContact(message)) {
      let buyerName = conv.buyerName?.trim() || "Buyer";
      let phoneE164: string | null = null;

      if (llm) {
        const contact = await extractContact({
          history: [
            ...history,
            { who: "buyer" as const, text: message },
            { who: "ai" as const, text: finalReplyText },
          ],
          llm,
          defaultCountry: row.agent.market ?? undefined,
          // Tiny JSON output ({name, phone}); a small cap bounds spend on a long
          // transcript.
          maxTokens: 128,
        });
        if (contact.name?.trim()) buyerName = contact.name.trim();
        phoneE164 = contact.phoneE164;
      }

      if (!phoneE164) {
        phoneE164 = extractPhoneCandidate(message, row.agent.market);
      }

      foundPhoneE164 = phoneE164;
      // PIPE-07: phone is the identity signal — promote with phone alone and
      // fall back the name so a "WhatsApp me at +54…" lead is never silently lost.
      if (phoneE164) {
        let res;
        try {
          res = await promoteWebChatConversation({
            conversationId: conv.id,
            name: buyerName,
            phoneE164,
          });
        } catch (err) {
          if (err instanceof AssignedRecordCollisionError) {
            return NextResponse.json(
              { error: "contact_assigned_to_another_agent" },
              { status: 409 },
            );
          }
          throw err;
        }
        captured = res.promoted;
        if (res.promoted) {
          // PUB-05: agent email locale is users.locale, not languages[0].
          const threadLocale = pickLeadLocale(row.agentLocale);
          // Demo leads never reach a human — suppress the inbox notification (and
          // the first-lead celebration) on the demo account, same as the spend +
          // escalation-notify guards above.
          if (!isDemo) {
            try {
              await notifyLeadArrived({
                to: row.agentEmail,
                agentDisplayName: row.agent.displayName,
                agentLocale: threadLocale,
                // PIPE-07: phone-only promote may leave name unset.
                buyerName,
                bodyPreview: message,
                threadHref: `${env.APP_URL}/${threadLocale}/app/inbox/${conv.id}`,
              });
            } catch (err) {
              console.warn("[listing-chat] notifyLeadArrived failed", err);
            }

            await maybeCelebrateFirstLead({
              userId: conv.userId,
              listingId: conv.listingId,
              buyerName,
              locale: threadLocale,
            });
          }
        }
      }
    }

    const remaining = Math.max(
      0,
      MAX_AI_REPLIES_PER_SESSION - aiReplies - (isBillableTurn ? 1 : 0),
    );
    const isNoModelFallback =
      llm === null || action.aiMeta?.model === "no_model_fallback";
    if (isNoModelFallback && conv.pendingContact && !foundPhoneE164) {
      return NextResponse.json({
        reply: finalReplyText,
        ...(action.kind === "send_photos" ? { photos } : {}),
        capture: true,
        captureReason: "escalated",
        captured: false,
        remaining,
      });
    }

    return NextResponse.json({
      reply: finalReplyText,
      ...(action.kind === "send_photos" ? { photos } : {}),
      captured,
      // An unbilled photo turn consumed no budget, so it must not burn a remaining
      // slot either (consistent with the recount that excludes it).
      remaining,
    });
  });
}

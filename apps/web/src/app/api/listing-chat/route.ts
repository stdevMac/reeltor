import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { and, desc, eq, sql } from "drizzle-orm";
import {
  agentProfile,
  conversations,
  db,
  getSetting,
  insertOutbox,
  listings,
  leads,
  messages,
  countMemberUsage,
  notifyMemberCapReached,
  returnMemberUsage,
  touchLead,
  users,
  type Conversation,
} from "@reeltor/db";
import {
  aiReplySql,
  messageDeliveredSql,
  messageKindIn,
  messageKindSql,
  messageSpeakerSql,
} from "@reeltor/db/message-kind";
import * as Sentry from "@sentry/nextjs";
import {
  detectVisitChange,
  isBareCancel,
  pickedTimeIndex,
  detectLocale,
  detectOptOut,
  detectOptOutLocale,
  detectViewingIntent,
  extractContact,
  fillNames,
  shouldDeferViewingShortCircuit,
  handleInbound,
  introduceAi,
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
import { upcomingVisit,
  computeOpenSlots,
  closeChoice,
  decideViewingPolicy,
  openViewingOffer,
  type NumberedChoices,
  getOrCreateSchedulingSettings,
  requestViewing,
} from "@reeltor/scheduling";
import {
  ensureWebChatConversation,
  listPublicListingPhotosById,
  promoteWebChatConversation,
  isPubliclyServeable,
  knownMarket,
  projectPublic,
  publicListingTitle,
  viewingLabelForBuyer,
} from "@reeltor/listings";
import { getMessages } from "@reeltor/i18n";
import { notifyLeadArrived, viewingLink } from "@reeltor/storage-notify/notify";
import { loadThreadAgent } from "@/lib/thread-agent";
import { e164ToJid } from "@/lib/viewing-conversation";
import {
  listingChatHoldNotifyIntent,
  listingChatNoSlotsEscalation,
} from "./viewing-notify";
import { publicPhotoUrl } from "@/lib/public-cover";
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
import {
  chatToCatalogLocale,
  pageToChatLocale,
  viewingPagePath,
} from "@/lib/chat-locale";
import {
  capturedPhone,
  maybeNotifyEscalation,
} from "@/lib/listing-chat-agent-alert";
import { promisesContact } from "@/lib/contact-promise";
import { introducedName } from "@/lib/name-in-text";
import { findPhonesInText, isOwnNewNumber, isSomeoneElsesNumber } from "@/lib/phone-in-text";
import { env } from "@/env";

// Matches the runtime convention of every other DB-using route in this app:
// the DB client + @reeltor/pipeline/notify need Node APIs, not the Edge runtime.
export const runtime = "nodejs";

const MAX_AI_REPLIES_PER_SESSION = 8;
const MAX_CHAT_PHOTOS = 6;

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

/** What the thread is called until the buyer gives a name. */
const FALLBACK_BUYER_NAME = "Buyer";

/** The live setting: this process does not keep PRODUCT_NAME current. */
async function productName(): Promise<string | undefined> {
  return getSetting("PRODUCT_NAME").catch(() => undefined);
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

  // Resized copies: originals may carry the GPS position of a hidden address.
  return rawPhotos.slice(0, MAX_CHAT_PHOTOS).map((p, index) => ({
    id: p.id,
    url: publicPhotoUrl(input.listingId, p.id, p.r2Key, 1600),
    alt: p.caption ?? `${input.titleFallback} photo ${index + 1}`,
    caption: p.caption,
    roomTag: p.roomTag,
    isAiEnhanced: p.isAiEnhanced,
  }));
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
      who: messageSpeakerSql(),
      bodyText: messages.bodyText,
    })
    .from(messages)
    .where(eq(messages.conversationId, conversationId))
    .orderBy(desc(messages.createdAt))
    .limit(40);
  return rows
    .slice()
    .reverse()
    .flatMap(({ who, bodyText }) =>
      who && bodyText ? [{ who, text: bodyText }] : [],
    );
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
 * Set by the handler when a Turnstile solve should mint a fresh session
 * credential; the POST wrapper below turns it into a Set-Cookie. Threading it
 * out-of-band keeps all ~15 response sites in the handler untouched.
 */
interface PendingChatCookie {
  credential?: string;
  /**
   * Tells the agent about the lead this turn produced. Runs once the turn is
   * over, whichever way it ended, so it can carry a name the model read later.
   */
  notifyLead?: () => Promise<void>;
  /** Names the thread from the buyer's own words when no model has. */
  nameBuyer?: () => Promise<void>;
}

export async function POST(req: NextRequest) {
  const pending: PendingChatCookie = {};
  let res: Awaited<ReturnType<typeof handleChatPost>>;
  try {
    res = await handleChatPost(req, pending);
  } finally {
    await pending.nameBuyer?.().catch((err) => {
      console.warn("[listing-chat] naming the buyer failed", err);
    });
    await pending.notifyLead?.();
  }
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

  let conv: Conversation = await ensureWebChatConversation({
    agentUserId: row.listing.userId,
    listingId: row.listing.id,
    sessionId,
  });
  // Whoever answers this buyer now. The calendar and the facts stay row.agent's.
  const threadAgent =
    conv.userId === row.listing.userId
      ? {
          userId: row.listing.userId,
          email: row.agentEmail,
          locale: row.agentLocale,
          displayName: row.agent.displayName,
          bio: row.agent.bio,
          webChatAiEnabled: row.agent.webChatAiEnabled,
        }
      : await loadThreadAgent(conv.userId);

  // Persist the inbound regardless of what happens next (lead trail).
  const [inbound] = await db
    .insert(messages)
    .values({
      conversationId: conv.id,
      direction: "in",
      senderJid: conv.buyerJid,
      bodyText: message,
      aiMeta: { source: "web_chat" },
    })
    .returning({ id: messages.id });

  // Opt-out is terminal + durable: once this web session has opted out, never
  // run the AI or charge again. The inbound above is kept for the trail.
  if (conv.mode === "opted_out") {
    return NextResponse.json({ optedOut: true, captured: false, remaining: 0 });
  }

  // The language of the chat follows what the buyer writes, and the page while
  // that says nothing. Kept on the thread: viewing notices are written in it.
  const chatLocale = detectLocale(message, {
    // A short first message ("visita?") must not beat the page the buyer reads.
    conversationLocale: isChatLocale(conv.buyerLocale)
      ? conv.buyerLocale
      : pageLocale,
  });
  if (conv.buyerLocale !== chatLocale) {
    await db
      .update(conversations)
      .set({ buyerLocale: chatLocale })
      .where(eq(conversations.id, conv.id));
    conv = { ...conv, buyerLocale: chatLocale };
  }

  // FRESH opt-out: honor a typed STOP/BAJA/"no me contactes" on THIS turn BEFORE
  // the credit/cap gate below. Mirrors wa-runner engine.ts (the text-first
  // opt-out check that precedes the mode/cap gates). Without this, a buyer who
  // typed STOP while the agent had 0 message credits or after the 8-reply cap
  // hit the credit/cap short-circuit first and got the capture card — leaving
  // NO durable mode='opted_out' (a CAN-SPAM gap). The deterministic detector
  // runs with no LLM call and no spend; the inbound is already persisted above.
  const nextVisit = await upcomingVisit(conv.id);
  const visitAhead = detectVisitChange(message) ? nextVisit : null;
  if (detectOptOut(message) && !(visitAhead && isBareCancel(message))) {
    const optOutLocale = detectOptOutLocale(message, chatLocale) ?? chatLocale;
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

  // A number typed in any turn makes a lead, before the branches below that
  // answer without the model (viewings, limits, AI off, agent handling).
  let captured = false;
  // The agent already gets an email about this turn, with this message in it.
  let agentTold = false;
  const market = knownMarket(row.listing.market, row.agent.market);
  const phones = findPhonesInText(message, market);
  const stampPhone = async (phoneE164: string) => {
    if (!inbound) return;
    await db
      .update(messages)
      .set({ aiMeta: { source: "web_chat", phoneE164 } })
      .where(eq(messages.id, inbound.id));
  };
  const offered = phones.find((found) => !isSomeoneElsesNumber(found));
  if (offered && conv.pendingContact) {
    const phoneE164 = offered.phone;
    // Phone is the identity signal: promote with it alone and fall back the
    // name so a "WhatsApp me at +54…" lead is never lost.
    const promotion = await promoteWebChatConversation({
      conversationId: conv.id,
      name: conv.buyerName?.trim() || FALLBACK_BUYER_NAME,
      phoneE164,
    });
    captured = agentTold = promotion.promoted;
    conv = promotion.conversation;
    if (captured) {
      await stampPhone(phoneE164);
      // Nobody staffs the demo inbox.
      if (!isDemo) {
        pending.notifyLead = async () => {
          const buyerName = conv.buyerName ?? FALLBACK_BUYER_NAME;
          const threadLocale = pickLeadLocale(threadAgent.locale);
          try {
            await notifyLeadArrived({
              to: threadAgent.email,
              agentDisplayName: threadAgent.displayName,
              agentLocale: threadLocale,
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
        };
      }
    }
  } else if (phones.length > 0 && !conv.pendingContact) {
    const current = await capturedPhone(conv.id);
    const corrected = phones
      .filter((found) => found.phone !== current && isOwnNewNumber(found))
      .at(-1)?.phone;
    if (corrected) {
      const promotion = await promoteWebChatConversation({
        conversationId: conv.id,
        name: conv.buyerName?.trim() || FALLBACK_BUYER_NAME,
        phoneE164: corrected,
        replacePhone: true,
      });
      conv = promotion.conversation;
      await stampPhone(corrected);
      if (!isDemo) {
        agentTold = true;
        pending.notifyLead = async () => {
          const threadLocale = pickLeadLocale(threadAgent.locale);
          await maybeNotifyEscalation({
            agentUserId: threadAgent.userId,
            conversationId: conv.id,
            to: threadAgent.email,
            agentDisplayName: threadAgent.displayName,
            agentLocale: threadLocale,
            buyerName: conv.buyerName,
            said: message,
            inboxHref: `${env.APP_URL}/${threadLocale}/app/inbox/${conv.id}`,
            phoneChanged: true,
          });
        };
      }
    }
  }

  const needsName = () =>
    !conv.pendingContact &&
    (!conv.buyerName || conv.buyerName === FALLBACK_BUYER_NAME);
  const nameBuyer = async (readName: () => Promise<string | null>) => {
    if (!needsName()) return;
    const phoneE164 = await capturedPhone(conv.id);
    const name = phoneE164 && (await readName());
    if (!name) return;
    const named = await promoteWebChatConversation({
      conversationId: conv.id,
      name,
      phoneE164,
      replacePhone: true,
    });
    conv = named.conversation;
  };
  // Without a model, only an unmistakable "I'm Ana" counts.
  const nameFromWords = () =>
    nameBuyer(async () => {
      for (const { who, text } of await loadHistory(conv.id)) {
        const name = who === "buyer" ? introducedName(text) : null;
        if (name) return name;
      }
      return null;
    });
  pending.nameBuyer = nameFromWords;

  /** No contact yet. Nobody staffs the demo inbox, so its visitors keep asking. */
  const needsCard = () => conv.pendingContact && !isDemo;
  /** Whether this message answers one the agent wrote by hand. */
  const agentWroteLast = async () => {
    const [, previous] = await db
      .select({ kind: messageKindSql() })
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, conv.id),
          // Only what somebody said, not what was sent on its own.
          messageKindIn(["buyer", "agent_inbox", "agent_phone", "ai", "holding"]),
          messageDeliveredSql(),
        ),
      )
      .orderBy(desc(messages.createdAt))
      .limit(2);
    return previous?.kind === "agent_inbox" || previous?.kind === "agent_phone";
  };

  // The agent took this thread over (any manual inbox reply does) or paused the
  // AI: stay silent instead of talking over the human, like the worker engine
  // does. The agent's own reply reaches the widget over the live stream.
  if (conv.mode === "taken_over" || conv.mode === "paused") {
    await db
      .update(conversations)
      .set({ lastMessageAt: new Date() })
      .where(eq(conversations.id, conv.id));
    return NextResponse.json({
      captured,
      agentHandling: true,
      // Whoever answers later needs a way to reach the buyer. While the agent
      // is in the chat, the card would only get in the way.
      ...(needsCard() && !(await agentWroteLast())
        ? { capture: true, captureReason: "escalated" }
        : {}),
    });
  }

  /**
   * Every answer goes out through here. One that promises word from the agent,
   * or needs the buyer's details to come true, brings the contact card with it
   * until there is a contact.
   */
  const say = async (
    reply: string,
    {
      aiMeta,
      needsContact = false,
      ...extra
    }: {
      aiMeta: Record<string, unknown>;
      needsContact?: boolean;
      remaining: number;
      [field: string]: unknown;
    },
  ) => {
    await db.insert(messages).values({
      conversationId: conv.id,
      direction: "out",
      senderJid: null,
      bodyText: reply,
      aiMeta: { source: "web_chat", ...aiMeta },
    });
    await db
      .update(conversations)
      .set({ lastMessageAt: new Date() })
      .where(eq(conversations.id, conv.id));
    return NextResponse.json({
      reply,
      ...extra,
      ...(needsCard() &&
      // They gave somebody else's number: ask for theirs.
      (needsContact || phones.length > 0 || promisesContact(reply))
        ? { capture: true, captureReason: "escalated" }
        : {}),
      captured,
    });
  };

  /** Passes this message to the agent and tells the buyer so. */
  const passToAgent = async (
    reply: string,
    opts: {
      aiMeta: Record<string, unknown>;
      remaining: number;
      mail?: ReturnType<typeof listingChatNoSlotsEscalation>;
    },
  ) => {
    const { mail, ...rest } = opts;
    // Nobody staffs the demo inbox.
    if (!isDemo && !agentTold && threadAgent.email) {
      const agentLocale = pickLeadLocale(threadAgent.locale);
      await maybeNotifyEscalation({
        agentUserId: threadAgent.userId,
        conversationId: conv.id,
        ...(mail ?? {
          to: threadAgent.email,
          agentDisplayName: threadAgent.displayName,
          agentLocale,
          buyerName: conv.buyerName,
          said: message,
          inboxHref: `${env.APP_URL}/${agentLocale}/app/inbox/${conv.id}`,
        }),
      });
    }
    // For the reminder about a question left open.
    await db
      .update(conversations)
      .set({ lastEscalatedAt: new Date(), escalationPingCount: 0, escalationLastPingAt: null })
      .where(eq(conversations.id, conv.id));
    return say(reply, {
      ...rest,
      aiMeta: { ...rest.aiMeta, passedOn: true },
      needsContact: true,
      escalated: true,
    });
  };
  const passedOnText = (locale: ChatLocale, aiOff = false) => {
    const { ai } = getMessages(chatToCatalogLocale(locale));
    return fillNames(aiOff ? ai.webEscalatedAckAiOff : ai.webEscalatedAck, {
      agent: threadAgent.displayName,
    });
  };
  /** The introduction owed on first contact when the model does not write it. */
  const introduce = async (locale: ChatLocale, automatic: boolean) =>
    introduceAi(chatToCatalogLocale(locale), {
      agentName: threadAgent.displayName,
      brand: await productName(),
      automatic,
    });

  // The AI is out of the picture (switched off, over a limit, or failing). An
  // anonymous buyer gets the capture card; one who already left a contact never
  // sees that card again, so tell them and alert the agent instead of leaving
  // the message unanswered.
  const handOffToAgent = async (remaining = 0) => {
    if (conv.pendingContact || isDemo) {
      return capture(remaining > 0 ? "escalated" : "limit");
    }
    await nameFromWords();
    return passToAgent(passedOnText(chatLocale, true), {
      aiMeta: { escalated: true },
      remaining,
    });
  };

  // Per-agent switch: this agent turned the AI off for web-chat. Skip the model
  // entirely and drop straight to the WhatsApp-capture card — no LLM call, no
  // credit spent. The visitor leaves their number and the agent continues on
  // WhatsApp. The inbound message is already recorded above, so the question
  // still travels to the agent on capture.
  if (!threadAgent.webChatAiEnabled) {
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
    // pinning aiReplies at 0 so the session cap never tripped.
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
    // just refuse to do any billable AI work for a throttled agent. The buyer
    // still gets the contact card, or word that the agent was told.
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
        `listing-chat-agent:${threadAgent.userId}`,
        AGENT_AI_RL_LIMIT,
        AGENT_AI_RL_WINDOW_S,
      );
      if (!agentRl.allowed) {
        return handOffToAgent(MAX_AI_REPLIES_PER_SESSION - aiReplies);
      }
    }

    // A thread with a number still needs a name. It is read on the turns that
    // reach this point, until the buyer gives one.
    let nameRead = false;
    const readBuyerName = async () => {
      if (nameRead || !needsName()) return;
      nameRead = true;
      if (llm) {
        await nameBuyer(async () => {
          const contact = await extractContact({
            // This turn's message is already stored, so it is in the history.
            history: await loadHistory(conv.id),
            llm,
            // Tiny JSON output; a small cap bounds spend on a long transcript.
            maxTokens: 128,
          });
          return contact.name;
        });
      }
      await nameFromWords();
    };

    // Deterministic viewing turns run BEFORE the LLM, mirroring wa-runner: a
    // buyer asking to visit gets the agent's real open slots (the availability
    // configured in the app), and a numbered reply books a tentative hold. Kept
    // behind the credits/cap gate above so viewing replies are budgeted like AI
    // replies.
    let viewing: Awaited<ReturnType<typeof decideViewingPolicy>> = null;
    let openOffer: Awaited<ReturnType<typeof openViewingOffer>> = null;
    const offeredSlotsRef: {
      current: Array<{ startAt: string; endAt: string }> | null;
    } = { current: null };
    try {
      viewing = !visitAhead && shouldDeferViewingShortCircuit(message)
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
          detectVisitChange,
          pickedTimeIndex,
          bookedVisit: async (_conversationId, listingId) => {
            const visit = visitAhead ?? (await upcomingVisit(conv.id, listingId));
            return visit
              ? {
                  startAt: visit.startAt,
                  status: visit.status,
                  manageUrl: visit.buyerToken
                    ? `${env.APP_URL}${viewingPagePath(visit.buyerToken, chatLocale)}`
                    : null,
                }
              : null;
          },
          acceptsViewings: async () =>
            isPubliclyServeable(row.listing) &&
            Boolean(row.listing.acceptsViewings),
          timezone: async () => row.agent.timezone ?? "UTC",
          computeOpenSlots: (userId) =>
            computeOpenSlots(userId, {
              workspaceOrgId: row.listing.orgId,
            }),
          settings: (userId) => getOrCreateSchedulingSettings(userId),
          openOffer: async (conversationId, listingId) => {
            openOffer = await openViewingOffer(conversationId, listingId);
            return openOffer;
          },
          listingName: async () =>
            viewingLabelForBuyer(
              row.listing,
              false,
              chatToCatalogLocale(chatLocale),
            ),
          onOffer: (slots) => {
            offeredSlotsRef.current = slots;
          },
          requestViewing: async (a) => {
            // The booking, and the notice to the agent, carry it.
            await readBuyerName();
            const [lead] = await db
              .select()
              .from(leads)
              .where(eq(leads.conversationId, conv.id))
              .limit(1);
            const res = await requestViewing({
              userId: a.userId,
              listingId: a.listingId,
              conversationId: a.conversationId,
              buyerJid: a.buyerJid,
              buyerName: conv.buyerName,
              buyerWhatsappE164: await capturedPhone(conv.id),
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
                if (lead) {
                  await touchLead(tx, lead, {
                    userId: conv.userId,
                    conversationId: conv.id,
                    replaceThread: false,
                    now: new Date(),
                  });
                }
                const inboxUrl = viewingLink(
                  env.APP_URL,
                  row.agentLocale,
                  a.startAt,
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
            if (res.ok && openOffer) await closeChoice(openOffer.messageId);
            return {
              ok: res.ok,
              reason: res.ok ? undefined : res.reason,
              // Without WhatsApp this page is how the buyer follows the request.
              manageUrl:
                res.ok && res.viewing.buyerToken
                  ? `${env.APP_URL}${viewingPagePath(res.viewing.buyerToken, chatLocale)}`
                  : null,
            };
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
      // No credit spend (booking assist is free) and no LLM.
      return say(bookingFailText, {
        aiMeta: { viewingError: true },
        remaining: MAX_AI_REPLIES_PER_SESSION - aiReplies,
      });
    }
    if (viewing) await readBuyerName();
    if (viewing) {
      // First-contact disclosure: the deterministic viewing short-circuit bypasses
      // handleInbound, so on the FIRST AI outbound of the thread it must carry the
      // self-ID + opt-out hint itself — mirroring the WhatsApp engine and the
      // LLM-answer path. The inbound for this turn is already persisted as 'in', so
      // "no AI reply yet" means this is the first one. Inlined via
      // the same i18n keys the answer path uses (no wa-runner import).
      const [{ count: priorOut }] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(messages)
        .where(
          and(
            eq(messages.conversationId, conv.id),
            aiReplySql(),
          ),
        );
      let viewingReply = viewing.text;
      if (priorOut === 0) {
        const { optOutHint } = getMessages(chatToCatalogLocale(chatLocale)).ai
          .firstContact;
        viewingReply = `${await introduce(chatLocale, llm === null)}\n${optOutHint}\n\n${viewing.text}`;
      }
      const viewingMeta = { viewing: true };
      const remaining = Math.max(0, MAX_AI_REPLIES_PER_SESSION - aiReplies - 1);
      if (viewing.kind === "escalate") {
        return passToAgent(viewingReply, {
          aiMeta: viewingMeta,
          remaining,
          // A visit they have already: their own words say what about it.
          mail: viewing.reason === "visit_change" ? undefined : listingChatNoSlotsEscalation({
            to: threadAgent.email,
            agentDisplayName: threadAgent.displayName,
            agentLocale: pickLeadLocale(threadAgent.locale),
            buyerName: conv.buyerName,
            inboxHref: `${env.APP_URL}/${pickLeadLocale(threadAgent.locale)}/app/inbox/${conv.id}`,
            listingLabel:
              row.listing.neighborhood ??
              row.listing.addressPublicPart ??
              row.listing.slug,
          }),
        });
      }
      const capturedOfferedSlots = offeredSlotsRef.current;
      const offeredSlots =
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
      return say(viewingReply, {
        aiMeta: offeredSlots
          ? {
              ...viewingMeta,
              choices: {
                of: "times",
                listingId: row.listing.id,
                slots: capturedOfferedSlots ?? [],
              } satisfies NumberedChoices,
            }
          : { ...viewingMeta, ...(viewing.booked && { booked: true }) },
        // The agent cannot confirm a visit to somebody they cannot reach. The
        // hold expires on its own if the buyer never leaves a contact.
        needsContact: viewing.booked === true,
        remaining,
        ...(offeredSlots ? { offeredSlots } : {}),
      });
    }

    // The monthly cap a manager can set for an agent.
    const aiReply = { userId: conv.userId, orgId: conv.orgId, kind: "message" as const };
    const counted = llm !== null && !isDemo;
    if (counted && !(await countMemberUsage(aiReply)).allowed) {
      await notifyMemberCapReached(conv.userId, "message");
      return handOffToAgent();
    }

    const history = await loadHistory(conv.id);

    let action;
    try {
      action = await handleInbound({
        agentName: threadAgent.displayName,
        agentBio: threadAgent.bio ?? null,
        brandName: await productName(),
        // Sizes are given in the unit of the agent's market.
        listing: { ...row.listing, market },
        history,
        buyerName: conv.buyerName,
        buyerMessage: message,
        llm,
        // Flash-default + Pro-on-escalation: handleInbound consults the stronger
        // model ONLY on a soft miss (mirrors wa-runner). Without this the web chat
        // either ran Pro on every turn (old default) or never escalated to Pro.
        escalationLlm: llms?.escalation,
        channel: "web",
        hasVisitAhead: nextVisit !== null,
        timesOffered: openOffer !== null,
        conversationLocale: chatLocale,
        // Settled above, against the language of the page. The history holds this
        // very message, which would count for itself.
        buyerLocale: chatLocale,
        // agentMarketLocale not available on agentProfile — omission is fine;
        // the handler falls back to conversationLocale which has the persisted
        // locale from prior turns.
        agentRentalRequirements: row.agent.rentalRequirements ?? null,
      });
    } catch {
      // LLM outage / handler error: not terminal for the session, so the buyer
      // can keep asking.
      if (counted) await returnMemberUsage(aiReply).catch(() => {});
      return handOffToAgent(MAX_AI_REPLIES_PER_SESSION - aiReplies);
    }

    if (action.kind !== "opt_out") await readBuyerName();

    // Opt-out is honored on the web channel too: acknowledge, mark the
    // conversation terminal (durable — future turns short-circuit above), and do
    // NOT promote to a lead or charge. Mirrors the wa-runner engine opt_out path.
    if (action.kind === "opt_out") {
      pending.notifyLead = undefined;
      pending.nameBuyer = undefined;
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
        titleFallback: publicListingTitle(
          projectPublic(row.listing),
          action.locale,
        ),
      });
      const fallback = photoFallbackText(action.locale);
      finalReplyText =
        photos.length > 0
          ? action.caption
          : history.some((h) => h.who === "ai")
            ? fallback
            : `${await introduce(action.locale, llm === null)}\n\n${fallback}\n\n${
                getMessages(chatToCatalogLocale(action.locale)).ai.firstContact
                  .optOutHint
              }`;
    }
    if (!finalReplyText) {
      // The canned text is free of credit spend, but the model already ran, so
      // `llmCalled` counts the turn against the session budget.
      return passToAgent(passedOnText(action.locale), {
        aiMeta: { escalated: true, llmCalled: true },
        remaining: Math.max(0, MAX_AI_REPLIES_PER_SESSION - aiReplies - 1),
      });
    }

    // Photo sends are media fulfillment, not a paid text-answer turn. When public
    // photos exist we return a structured photo strip to the widget; when they do
    // not, we replace the model's "here are photos" style caption with a truthful
    // gallery fallback. Either way, do not spend a message credit for this branch.
    const isBillableTurn = action.kind === "answer";

    const remaining = Math.max(
      0,
      MAX_AI_REPLIES_PER_SESSION - aiReplies - (isBillableTurn ? 1 : 0),
    );
    const isNoModelFallback =
      llm === null || action.aiMeta?.model === "no_model_fallback";
    // Their number is known, so the agent can answer: asking for it once more
    // would leave the question where nobody sees it.
    if (isNoModelFallback && action.kind === "answer" && !conv.pendingContact && !isDemo) {
      return handOffToAgent(remaining);
    }
    return say(finalReplyText, {
      // B0: both answer and photo turns ran handleInbound — mark llmCalled so
      // the session budget counts them. photoSend / photoCaptionNoMedia still
      // mean "no credit spend" for the ledger; they no longer escape the
      // budget recount (the model already ran).
      aiMeta: isBillableTurn
        ? { llmCalled: true, ...(isNoModelFallback && { passedOn: true }) }
        : {
            llmCalled: true,
            photoSend: true,
            photoCount: photos.length,
            ...(photos.length === 0 ? { photoCaptionNoMedia: true } : {}),
          },
      needsContact: isNoModelFallback,
      ...(action.kind === "send_photos" ? { photos } : {}),
      // An unbilled photo turn consumed no budget, so it must not burn a remaining
      // slot either (consistent with the recount that excludes it).
      remaining,
    });
  });
}

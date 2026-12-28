import { randomBytes, randomUUID } from 'node:crypto';
import type { Locale } from "@reeltor/i18n";
import {
  detectLocale,
  detectOptOut,
  isBareCancel,
  detectViewingIntent,
  formatListingPrice,
  isChatLocale,
  isLocalBaseUrl,
  isOpenRouterBaseUrl,
  isSttConfigured,
  MAX_PORTFOLIO_CANDIDATES,
  OpenAiCompatibleClient,
  resolveLlmConfigAsync,
  transcribeAudio,
  translateAgentReply,
  type ChatLocale,
  type LlmClient,
} from "@reeltor/conversation";
import { and, asc, desc, eq, inArray, isNotNull, sql, type SQL } from "drizzle-orm";
import {
  actorRecordPredicate,
  agentProfile,
  conversations,
  db,
  followMergedLead,
  getSettings,
  insertOutbox,
  leads,
  listingPhotos,
  listings,
  messages,
  inThreadWorkspace,
  resolveWorkspaceScope,
  setMemberAvailability,
  countMemberUsage,
  memberCapReached,
  notifyMemberCapReached,
  returnMemberUsage,
  users,
  loadWhatsappPairing,
  videos,
  viewingFlowSessions,
  workspaceOrgId,
} from "@reeltor/db";
import {
  describeInboundMedia,
  isDescribableMimeType,
} from "@reeltor/storage-notify/describe-inbound-media";
import { synthesizeVoiceReply } from "@reeltor/media/voice-reply";
import { localeToLang } from "@reeltor/media/voiceover-i18n";
import {
  CAROUSEL_CARD_BODY_MAX_CHARS,
  type CarouselCard,
} from "@reeltor/messaging";
import { upcomingVisit,
  closeChoice,
  computeOpenSlots,
  lastSuggestion,
  openChoice,
  openViewingOffer,
  getOrCreateSchedulingSettings,
  requestViewing as requestViewingDb,
  buildViewingFlowPayload,
  parseViewingFlowReply,
} from "@reeltor/scheduling";
import {
  excludeSamplesAndDrafts,
  getMarketProfile,
  isFieldPublic,
  knownMarket,
  M2_TO_SQFT,
  projectPublic,
  publicListingTitle,
  rankListingsForLead,
  scoreLeadAgainstListing,
  viewingLabelForBuyer,
} from "@reeltor/listings";
import {
  channelMediaUrl,
  putObject,
} from "@reeltor/storage-notify/r2";
import {
  viewingLink,
  notifyEscalation,
} from "@reeltor/storage-notify/notify";
import { type FollowedListing, ConversationHandlerPolicy } from "./conversation-policy";
import { createDrizzleConversationLookup } from "./conversation-lookup-drizzle";
import { inThreadOf, locateThread } from "./thread-holder";
import { decideViewing as decideViewingCore } from "./viewing-policy";
import type { AgentAlert } from "./agent-alerts";
import type { AlertEmail } from "./formatter";
import { buyerOwnWords } from "./buyer-turn-text";
import type { SentMeta } from "./policy";
import {
  Engine,
  HUMAN_CADENCE_JITTER,
  type AgentIdentity,
  type ContextLabelForBuyer,
  type EngineOptions,
  type RelayTranslator,
} from "./engine";
import { isNoneOfTheseReply, pickedListingIndex } from "@reeltor/conversation";
import { type ActiveListingSummary,
  extractListingSlugFromText,
  listAgentActiveListings,
  listingsNamedIn,
  listingsToName,
  backToCurrent,
  namesThisOne,
  otherListingsMeant,
  resolveConversationListing,
  resolveListingIdFromSlug,
  rosterLabel,
  rosterLabels,
  selectListingFromReply,
} from "./listing-anchor";
import { LeadExtractor } from "./lead-extractor";
import { runLeadSideEffects } from "./lead-side-effects";
import {
  downloadAndStoreMedia,
  MAX_INBOUND_MEDIA_BYTES,
  type StoredMedia,
} from "./media-store";
import { createOutcomeInterceptor } from "./viewing-outcome-reply";
import { DrizzleMessageRecorder } from "./message-recorder";
import { DrizzleConversationStorage } from "./storage-drizzle";
import type { EscalationPolicy } from "./policy";
import { e164ToJid, type WhatsappTransport } from "./transport/index";
import { EscalationRateMonitor, alertMalformedLlmOutput } from "./ai-alerts";
import type { Logger } from "pino";
import { FALLBACK_BUYER } from "../viewing-sweep";
import { resolveWaServiceAccess } from "./subscription-gate";

type ConversationCreditScope = { userId: string; orgId: string | null };

async function assertWaServiceAccess(
  scope: ConversationCreditScope,
): Promise<void> {
  if (!(await resolveWaServiceAccess(scope))) {
    throw new Error("subscription_inactive");
  }
}

/**
 * A buyer-facing charge belongs to the durable conversation, never to whichever
 * workspace the assignee happens to have selected when the callback runs.  A
 * user can own the same buyer JID in more than one Team, so ambiguity also fails
 * closed instead of guessing a credit pool.
 */
export async function resolveConversationCreditScope(
  assignedUserId: string,
  buyerJid: string,
): Promise<ConversationCreditScope> {
  const rows = await db
    .select({ userId: conversations.userId, orgId: conversations.orgId })
    .from(conversations)
    .where(
      and(
        inThreadWorkspace()
          ? await ownThread(assignedUserId, buyerJid)
          : and(
              eq(conversations.userId, assignedUserId),
              eq(conversations.buyerJid, buyerJid),
            ),
      ),
    )
    .limit(2);
  if (rows.length !== 1) {
    throw new Error(
      rows.length === 0
        ? "conversation billing target not found"
        : "conversation billing target is ambiguous",
    );
  }
  return rows[0]!;
}

async function resolveRecordedMessageCreditScope(
  messageId: string,
  buyerJid: string,
): Promise<ConversationCreditScope> {
  const [row] = await db
    .select({ userId: conversations.userId, orgId: conversations.orgId })
    .from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .where(
      and(eq(messages.id, messageId), eq(conversations.buyerJid, buyerJid)),
    )
    .limit(1);
  if (!row) throw new Error("recorded message billing target not found");
  return row;
}

type RequiredIdentity = "agentLocale" | "agentWorkOwnJid" | "agentPersonalJid";

export interface AgentEngineDeps
  extends Pick<AgentIdentity, RequiredIdentity>,
    Partial<Omit<AgentIdentity, RequiredIdentity>> {
  /** The identity as saved right now; the fields here are where it starts. */
  loadIdentity?: () => Promise<AgentIdentity>;
  userId: string;
  transport: WhatsappTransport;
  /** Null when no model is configured: replies use the no-model fallback. */
  llm: LlmClient | null;
  /**
   * Optional stronger model (e.g. Pro) consulted only when `llm` (e.g. Flash)
   * is uncertain. Wired into the buyer-facing conversation policy. Lead
   * extraction and command-channel translation deliberately stay on the
   * cheaper `llm` — they don't need the escalation tier.
   */
  escalationLlm?: LlmClient;
  contextLabelForBuyer?: ContextLabelForBuyer;
  /** ESC-4: buyer-preference resolver for the escalation summary. */
  leadPrefsForBuyer?: (buyerJid: string) => Promise<import('./lead-prefs-drizzle').EscalationPrefs | null>;
  onError?: (err: unknown) => void;
  /** Monthly message grant for usage % calculation. If absent, warnings are skipped. */
  monthlyMessageGrant?: number;
  /** App base URL → escalation deep-link (ESC-4). */
  appUrl?: string;
  /** Approved template for 131047 outside-window personal pings. */
  escalationTemplate?: { name: string; language: string } | null;
  /** Inbox base URL for the out-of-band escalation email CTA. */
  inboxBaseUrl?: string;
  /** AI-2: per-buyer debounce window. Omit in unit tests; prod passes 3000ms. */
  debounce?: { windowMs: number };
  /** T1 observability: structured logger for AI decision log lines. */
  logger?: Logger;
  /** When true, wire the demo layer: no-op billing, demo caps, escalation narration. */
  isDemo?: boolean;
  /**
   * M2: normal-command Redis client (the shared `pubRedis` from main.ts) used to
   * back the per-buyer/day AI-reply cap (INCR + EXPIRE). Threaded in rather than
   * constructed here so the composition layer doesn't own a second connection and
   * tests can omit it (→ no cap). Typed as the minimal INCR/EXPIRE surface so this
   * module takes on no ioredis import.
   */
  commandRedis?: {
    incr: (key: string) => Promise<number>;
    expire: (key: string, seconds: number) => Promise<unknown>;
    /** Used by the demo `/clear` reset to drop a buyer's per-phone cap key. */
    del?: (key: string) => Promise<unknown>;
  };
  /**
   * A2: enqueue an off-hours escalation summary to fire at `deferUntil` (epoch
   * ms). Threaded into the Engine so off-hours deferral is functional in prod.
   * Omit in tests (→ always ping immediately — today's default behaviour).
   */
  enqueueDeferredEscalation?: (
    job: AgentAlert,
    deferUntil: number,
  ) => Promise<void>;
  /** The engine of a teammate, started if need be. */
  engineOf?: (userId: string) => Promise<Engine | null>;
}

/**
 * M2: max AI replies per buyer per UTC day before the runner stops paying for
 * LLM turns and hands the thread off to the human agent. A single known buyer
 * hammering an agent could otherwise drain that agent's message credits to zero.
 * Override via WA_BUYER_DAILY_CAP; defaults to 40 (a generous real-buyer cadence).
 */
const WA_BUYER_DAILY_CAP = Number(process.env.WA_BUYER_DAILY_CAP) || 40;

/** "2026-03-14 22:30" on the agent's clock, or marked as UTC without one. */
export function noteTime(at: Date, timeZone: string | null): string {
  try {
    if (timeZone) {
      return new Intl.DateTimeFormat("sv-SE", {
        timeZone,
        dateStyle: "short",
        timeStyle: "short",
      }).format(at);
    }
  } catch {
    // An unknown zone reads as none.
  }
  return `${at.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** PIPE-08: YYYY-MM-DD in an IANA timezone (falls back to UTC on invalid). */
export function calendarDayInTimezone(
  timeZone: string,
  now: Date = new Date(),
): string {
  try {
    // en-CA yields ISO-like YYYY-MM-DD for most ICU builds.
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
    const y = parts.find((p) => p.type === "year")?.value;
    const m = parts.find((p) => p.type === "month")?.value;
    const d = parts.find((p) => p.type === "day")?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    /* invalid zone */
  }
  return now.toISOString().slice(0, 10);
}

/**
 * Demo-only: how many photos to send per "show me photos" turn. The real path
 * sends the handler's fixed count (2); the demo sends a fuller batch AND
 * advances a per-buyer rotation cursor so a repeated "got others?" surfaces
 * DIFFERENT photos instead of re-sending the same first two (the reported bug).
 * 3 gives clean, mostly-fresh rotation across a typical 5-photo demo gallery.
 */
const DEMO_PHOTO_BATCH = Number(process.env.WA_DEMO_PHOTO_BATCH) || 3;

/**
 * Hard per-turn ceiling on buyer-facing media bubbles, across demo AND real
 * accounts. Kept separate from DEMO_PHOTO_BATCH so raising the demo's rotation
 * window can never quietly raise the number of billable messages a real buyer
 * receives in one turn.
 */
const MAX_BUYER_MEDIA_PER_TURN =
  Number(process.env.WA_MAX_BUYER_MEDIA_PER_TURN) || 3;

/** Code default when agent_profile.voice_reply_daily_cap is null. */
const DEFAULT_VOICE_REPLY_DAILY_CAP =
  Number(process.env.WA_VOICE_REPLY_DAILY_CAP) || 40;

/** CTA button label. Kept short: the carousel button cap is 20 characters. */
const CAROUSEL_CTA_LABEL: Record<Locale, string> = {
  "es-AR": "Ver ficha",
  "pt-BR": "Ver detalhes",
  en: "View listing",
};

function chatToCatalogLocale(locale: "es" | "en" | "pt"): Locale {
  if (locale === "es") return "es-AR";
  if (locale === "pt") return "pt-BR";
  return "en";
}

export interface AgentNewRequestInput {
  viewingId: string;
  userId: string;
  listingLabel: string | null;
  buyerName: string | null;
  startAt: Date;
  endAt: Date;
  personalE164: string | null;
  agentDisplayName: string | null;
  agentTimezone: string | null;
  ownerLocale: "en" | "es-AR" | "pt-BR" | null;
  ownerEmail: string | null;
  appUrl: string;
}

/**
 * Format the viewing start for the agent EMAIL body. agent_profile.timezone is
 * a free-text column, and Intl throws RangeError on an unknown zone. This
 * builder runs INSIDE the booking transaction, so a throw here would roll the
 * hold back and tell the buyer their slot was taken. Fall back to UTC instead.
 */
function agentWhenText(
  startAt: Date,
  locale: "en" | "es-AR" | "pt-BR",
  timeZone: string | null,
): string {
  const opts: Intl.DateTimeFormatOptions = {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  };
  try {
    return new Intl.DateTimeFormat(locale, {
      ...opts,
      timeZone: timeZone ?? "UTC",
    }).format(startAt);
  } catch {
    return new Intl.DateTimeFormat(locale, {
      ...opts,
      timeZone: "UTC",
    }).format(startAt);
  }
}

/**
 * Build the SAME outbox event the public booking route commits
 * (apps/web/src/app/api/listings/[id]/viewings/route.ts) so an in-chat AI hold
 * reaches the agent through the identical durable path.
 *
 * Channel choice: the caller passes the personal number only while the agent's
 * WhatsApp works, and then the ping is the right (and free) channel and we
 * deliberately do NOT also email. Without a personal number,
 * handleViewingNotification returns early with nothing sent
 * (viewing-notify-subscriber.ts), so the email block becomes the only channel
 * and is attached instead.
 *
 * The email block needs a non-empty buyer name (the worker's
 * parseViewingNotificationOutboxPayload rejects it otherwise, and this topic
 * retries forever), so a buyer without a name gets the generic label.
 */
export function buildAgentNewRequestOutboxEvent(input: AgentNewRequestInput): {
  topic: "viewing-notification";
  dedupeKey: string;
  payload: {
    notification: {
      kind: "agent_new_request";
      userId: string;
      viewingId: string;
      buyerName: string | null;
      startAtIso: string;
      listingLabel: string | null;
      agentPersonalJid: string | null;
      inboxUrl: string;
      agentTimezone: string | null;
      locale: string | null;
    };
    email?: {
      to: string;
      agentDisplayName: string;
      agentLocale: "en" | "es-AR" | "pt-BR";
      buyerName: string;
      whenText: string;
      listingLabel: string | null;
      inboxHref: string;
      calendar?: {
        viewingId: string;
        startAtIso: string;
        endAtIso: string;
      };
    };
    emailDelivery?: { state: "pending"; idempotencyKey: string };
  };
} {
  const inboxHref = viewingLink(
    input.appUrl,
    input.ownerLocale,
    input.startAt,
  );
  const agentPersonalJid = e164ToJid(input.personalE164);
  const agentLocale: "en" | "es-AR" | "pt-BR" =
    input.ownerLocale === "es-AR" || input.ownerLocale === "pt-BR"
      ? input.ownerLocale
      : "en";
  const dedupeKey = `viewing-request_${input.viewingId}`;
  const emailTo = input.ownerEmail;
  const emailBuyerName = input.buyerName?.trim() || FALLBACK_BUYER[agentLocale];
  return {
    topic: "viewing-notification",
    dedupeKey,
    payload: {
      notification: {
        kind: "agent_new_request",
        userId: input.userId,
        viewingId: input.viewingId,
        buyerName: input.buyerName,
        startAtIso: input.startAt.toISOString(),
        listingLabel: input.listingLabel,
        agentPersonalJid,
        inboxUrl: inboxHref,
        agentTimezone: input.agentTimezone,
        locale: input.ownerLocale,
      },
      ...(!agentPersonalJid && emailTo
        ? {
            email: {
              to: emailTo,
              agentDisplayName: input.agentDisplayName ?? "there",
              agentLocale,
              buyerName: emailBuyerName,
              whenText: agentWhenText(
                input.startAt,
                agentLocale,
                input.agentTimezone,
              ),
              listingLabel: input.listingLabel,
              inboxHref,
              calendar: {
                viewingId: input.viewingId,
                startAtIso: input.startAt.toISOString(),
                endAtIso: input.endAt.toISOString(),
              },
            },
            emailDelivery: {
              state: "pending" as const,
              idempotencyKey: dedupeKey,
            },
          }
        : {}),
    },
  };
}

/**
 * Builds an Engine for one agent with all DB-backed adapters wired in:
 *  - DrizzleConversationStorage for state-machine mode
 *  - DrizzleConversationLookup for AI context loading
 *  - DrizzleMessageRecorder for transcript persistence
 *  - LeadExtractor as a side-effect after each buyer message
 *
 * Caller passes in the transport and LLM client so the same composition
 * works for FakeTransport+FakeLlmClient dev runs and Baileys+Gemini prod.
 */
/**
 * Which stored derivative we actually hand to WhatsApp.
 *
 * The full master is 1080p CRF 20 with a closing card and routinely exceeds
 * WhatsApp's 16 MB media ceiling, which surfaces to the buyer as a failed send
 * (the engine then falls back to a bare link). The WhatsApp cut is rendered
 * specifically to fit; prefer it whenever the render produced one. Videos
 * rendered before 2026-07-24 have no cut and keep today's behaviour.
 */
export function pickDeliverableVideoKey(row: {
  masterKey: string | null;
  whatsappKey: string | null;
}): string | null {
  return row.whatsappKey ?? row.masterKey ?? null;
}

export function buildAgentEngine(initial: AgentEngineDeps): Engine {
  /** Everything below reads the identity from here when it needs it. */
  const deps = { ...initial };
  const storage = new DrizzleConversationStorage(deps.userId);
  const recorder = new DrizzleMessageRecorder(deps.userId);
  const lookup = createDrizzleConversationLookup(deps.userId);
  // Phase 7 (Gap B): the agent's market locale as a ChatLocale prior, used both
  // to pick the buyer's locale when their thread has no language signal yet and
  // to short-circuit translation in the common single-market case. Hoisted above
  // the policy so loadDisambiguation can use it as the disambiguation-question
  // locale fallback.
  const agentMarketLocale = (): ChatLocale =>
    deps.agentLocale === "es-AR"
      ? "es"
      : deps.agentLocale === "pt-BR"
        ? "pt"
        : "en";

  const escalationMonitor = new EscalationRateMonitor();

  const realPolicy = new ConversationHandlerPolicy({
    llm: deps.llm,
    escalationLlm: deps.escalationLlm,
    lookup,
    // D2: when the lookup returns null because the thread is unanchored and the
    // agent has >1 active listing, ask WHICH property instead of escalating.
    // Returns null (→ escalate) when there's no conv, the thread is already
    // anchored, or the agent has ≤1 active listing. The question is rendered in
    // the buyer's stored locale, falling back to the agent's market locale.
    hasVisitAhead: (buyerJid) => hasVisitAhead(deps.userId, buyerJid),
    timesOffered: async (conversationId, listingId) =>
      (await openViewingOffer(conversationId, listingId)) !== null,
    loadDisambiguation: async (buyerJid) => {
      const [conv] = await db
        .select({
          id: conversations.id,
          listingId: conversations.listingId,
          buyerLocale: conversations.buyerLocale,
          autonomyLevel: agentProfile.autonomyLevel,
        })
        .from(conversations)
        .leftJoin(agentProfile, eq(agentProfile.userId, conversations.userId))
        .where(
          and(
            eq(conversations.userId, deps.userId),
            eq(conversations.buyerJid, buyerJid),
          ),
        )
        .limit(1);
      if (!conv || conv.listingId) return null; // no conv or already anchored
      const roster = await listAgentActiveListings(deps.userId);
      if (roster.length <= 1) return null;
      const locale = isChatLocale(conv.buyerLocale)
        ? conv.buyerLocale
        : agentMarketLocale();
      return {
        locale,
        autonomyLevel: conv.autonomyLevel === "suggest" ? "suggest" : "auto",
        listings: rosterLabels(roster, locale).map((label, i) => ({
          id: roster[i]!.id,
          label,
        })),
        asked: (await openListingQuestion(conv.id))?.length ?? null,
      };
    },
    followNamedListing: (buyerJid, ownWords) =>
      followNamedListing(deps.userId, buyerJid, ownWords),
    countActiveListings: async () => {
      const roster = await listAgentActiveListings(deps.userId, 2);
      return roster.length;
    },
    // What this agent offers, also in a thread about a teammate's listing.
    loadPortfolio: async ({ buyerJid, excludeListingId, locale }) => {
      const { userId } = deps;
      const roster = await listAgentActiveListings(userId);
      const others = roster.filter((r) => r.id !== excludeListingId);
      if (others.length === 0) return [];
      const rows = await db
        .select()
        .from(listings)
        .where(inArray(listings.id, others.map((o) => o.id)));
      // Deterministic, explainable ranking: reuse the SAME scorer the leads
      // matching panel uses, against this buyer's already-extracted preferences.
      // No embeddings: the agent must be able to see why a property was offered.
      const [byAddress] = await db
        .select()
        .from(leads)
        .where(and(eq(leads.userId, userId), eq(leads.buyerJid, buyerJid)))
        .limit(1);
      const lead = byAddress && (await followMergedLead(db, byAddress));
      const ranked = lead
        ? rows
            .map((l) => ({ l, score: scoreLeadAgainstListing(l, lead).total }))
            .sort((a, b) => b.score - a.score)
            .map((r) => r.l)
        : rows;
      const [agent] = await db
        .select({ market: agentProfile.market })
        .from(agentProfile)
        .where(eq(agentProfile.userId, userId))
        .limit(1);
      const intl = locale === "es" ? "es-AR" : locale === "pt" ? "pt-BR" : "en";
      return ranked.slice(0, MAX_PORTFOLIO_CANDIDATES).map((l) => {
        const sqft = getMarketProfile(knownMarket(l.market, agent?.market)).areaUnit === "sqft";
        const area = l.m2 == null ? null : sqft ? Math.round(l.m2 * M2_TO_SQFT) : l.m2;
        return {
          id: l.id,
          label: publicListingTitle(projectPublic(l), intl),
          operation: isFieldPublic("operationType", l.fieldVisibility)
            ? l.operationType
            : null,
          propertyType: isFieldPublic("propertyType", l.fieldVisibility)
            ? l.propertyType
            : null,
          priceText:
            isFieldPublic("priceCents", l.fieldVisibility) && l.priceCents != null
              ? formatListingPrice(
                  l.priceCents,
                  l.currency ?? "USD",
                  intl,
                  isFieldPublic("operationType", l.fieldVisibility) ? l.operationType : null,
                )
              : null,
          beds: isFieldPublic("beds", l.fieldVisibility) ? l.beds : null,
          baths: isFieldPublic("baths", l.fieldVisibility) ? l.baths : null,
          areaText: area == null ? null : `${area} ${sqft ? "ft²" : "m²"}`,
          neighborhood: isFieldPublic("neighborhood", l.fieldVisibility)
            ? l.neighborhood
            : null,
        };
      });
    },
    onDecision: (d) => {
      escalationMonitor.record(d.kind === "escalate");
      const meta =
        "aiMeta" in d
          ? (d.aiMeta as Record<string, unknown> | undefined)
          : undefined;
      if (d.kind === "escalate" && meta?.schemaViolation) {
        alertMalformedLlmOutput(String(meta.model ?? "unknown"));
      }
      deps.logger?.info({ decision: d.kind, ...(meta ?? {}) }, "ai decision");
    },
    // Phase 10: proactive in-chat viewing booking. Calls the pure decideViewing
    // core with DB-backed deps so the AI can offer real open slots and book a
    // hold on a numbered reply. Resolved per-call with the conversation locale.
    //
    // A hold created on THIS path now commits an `agent_new_request` outbox
    // event in the same transaction as the hold, exactly like the public
    // booking route. Before this, only the public page notified, so an AI hold
    // could expire (holdExpiryHours, default 24h) before the agent ever learned
    // a buyer had asked to visit.
    decideViewing: async (args) => {
      let sentMeta: SentMeta | undefined;
      let offer: Awaited<ReturnType<typeof openViewingOffer>> = null;
      let settled = false;
      const decision = await decideViewingCore(
        {
          userId: args.userId,
          buyerJid: args.buyerJid,
          conversationId: args.conversationId,
          listingId: args.listingId,
          text: args.text,
          wantsToVisit: args.wantsToVisit,
        },
        {
          locale: args.locale,
          bookedVisit: async (conversationId, listingId) =>
            conversationId ? upcomingVisit(conversationId, listingId) : null,
          acceptsViewings: (listingId) =>
            listingAcceptsActiveViewings(listingId),
          timezone: async (userId) => {
            const [p] = await db
              .select({ tz: agentProfile.timezone })
              .from(agentProfile)
              .where(eq(agentProfile.userId, userId))
              .limit(1);
            return p?.tz ?? "UTC";
          },
          computeOpenSlots: (userId) => computeOpenSlots(userId),
          settings: (userId) => getOrCreateSchedulingSettings(userId),
          openOffer: async (conversationId, listingId) => {
            offer = await openViewingOffer(conversationId, listingId);
            return offer;
          },
          listingName: async (listingId) => {
            const [row] = listingId
              ? await db
                  .select()
                  .from(listings)
                  .where(eq(listings.id, listingId))
                  .limit(1)
              : [];
            return row
              ? viewingLabelForBuyer(row, false, chatToCatalogLocale(args.locale))
              : null;
          },
          onOffer: (slots) => {
            sentMeta = {
              choices: { of: "times", listingId: args.listingId, slots },
            };
          },
          requestViewing: async (a) => {
            // Load the notification's presentation data BEFORE the booking
            // transaction: reading on the pool from inside onCreated would hold
            // the hold's transaction open on a second connection.
            const [profile] = await db
              .select({
                personalE164: agentProfile.personalWhatsappE164,
                displayName: agentProfile.displayName,
                timezone: agentProfile.timezone,
              })
              .from(agentProfile)
              .where(eq(agentProfile.userId, a.userId))
              .limit(1);
            const [owner] = await db
              .select({ locale: users.locale, email: users.email })
              .from(users)
              .where(eq(users.id, a.userId))
              .limit(1);
            // The visit is on the calendar of the listing's agent, who may be a
            // teammate with a setup of their own.
            const onWhatsapp =
              (await loadWhatsappPairing(a.userId)).noticesTo === "whatsapp";
            const [listingRow] = a.listingId
              ? await db
                  .select({ label: listings.addressPublicPart })
                  .from(listings)
                  .where(eq(listings.id, a.listingId))
                  .limit(1)
              : [{ label: null as string | null }];
            const ownerLocale =
              owner?.locale === "es-AR" ||
              owner?.locale === "pt-BR" ||
              owner?.locale === "en"
                ? owner.locale
                : null;
            const [conv] = a.conversationId
              ? await db
                  .select({ buyerName: conversations.buyerName })
                  .from(conversations)
                  .where(eq(conversations.id, a.conversationId))
                  .limit(1)
              : [];
            const res = await requestViewingDb({
              userId: a.userId,
              listingId: a.listingId,
              conversationId: a.conversationId,
              buyerJid: a.buyerJid,
              buyerName: conv?.buyerName ?? null,
              buyerWhatsappE164: null,
              startAt: a.startAt,
              endAt: a.endAt,
              source: "whatsapp_ai",
              holdExpiryHours: a.holdExpiryHours,
              // M13: honor the agent's travel buffer (the public booking route
              // already threads it; in-chat WA bookings must too).
              bufferMin: a.bufferMin,
              onCreated: async (viewing, tx) => {
                await insertOutbox(
                  tx,
                  buildAgentNewRequestOutboxEvent({
                    viewingId: viewing.id,
                    userId: a.userId,
                    listingLabel: listingRow?.label ?? null,
                    buyerName: viewing.buyerName,
                    startAt: a.startAt,
                    endAt: a.endAt,
                    personalE164: onWhatsapp
                      ? (profile?.personalE164 ?? null)
                      : null,
                    agentDisplayName: profile?.displayName ?? null,
                    agentTimezone: profile?.timezone ?? null,
                    ownerLocale,
                    ownerEmail: owner?.email ?? null,
                    appUrl: deps.appUrl ?? "",
                  }),
                );
              },
            });
            // A repeated number must not book again.
            if (res.ok && offer) await closeChoice(offer.messageId);
            settled = res.ok;
            return res.ok ? { ok: true } : { ok: false, reason: res.reason };
          },
          // Outbound Flow is shipped; inbound nfm_reply is not wired through
          // KapsoTransport.dispatchInbound yet. Offering a Flow the engine
          // cannot book would drop the buyer's slot pick. Keep off until the
          // inbound path calls parseViewingFlowReply + requestViewing.
          flowEnabled: false,
          flowOffer: async (slots) => {
            const flowId = process.env.KAPSO_VIEWING_FLOW_ID;
            if (!flowId || !deps.transport.sendInteractive) return false;
            if (!args.conversationId) return false;
            const token = randomBytes(16).toString('hex');
            const [profile] = await db
              .select({ tz: agentProfile.timezone })
              .from(agentProfile)
              .where(eq(agentProfile.userId, args.userId))
              .limit(1);
            const [listingRow] = args.listingId
              ? await db
                  .select()
                  .from(listings)
                  .where(eq(listings.id, args.listingId))
                  .limit(1)
              : [];
            const flowLocale =
              args.locale === 'pt' ? 'pt' : args.locale === 'en' ? 'en' : 'es';
            await db.insert(viewingFlowSessions).values({
              flowToken: token,
              userId: args.userId,
              conversationId: args.conversationId,
              listingId: args.listingId,
              buyerJid: args.buyerJid,
              offeredSlots: slots.map((s) => ({
                startAt: s.startUtc.toISOString(),
                endAt: s.endUtc.toISOString(),
              })),
              expiresAt: new Date(Date.now() + 60 * 60 * 1000),
            });
            const payload = buildViewingFlowPayload({
              flowId,
              flowToken: token,
              locale: flowLocale,
              listingLabel: listingRow
                ? viewingLabelForBuyer(listingRow, false, flowLocale)
                : null,
              timezone: profile?.tz ?? 'UTC',
              slots,
            });
            try {
              await deps.transport.sendInteractive!(args.buyerJid, payload);
              return true;
            } catch (err) {
              console.error('[viewing-flow] send failed', err);
              return false;
            }
          },
        },
      );
      return decision?.kind === "answer"
        ? { ...decision, sentMeta, settled }
        : decision;
    },
  });

  const policy: EscalationPolicy = realPolicy;

  const extractor = new LeadExtractor({ userId: deps.userId, llm: deps.llm });

  const usageWarning = undefined;

  // Email escalation path. Built whenever an agent email is present —
  // REGARDLESS of sameNumberMode — so it's available as the fallback for the
  // WhatsApp case too (when the personal number is outside WhatsApp's 24h
  // window). In same-number mode it's the only delivery channel; in
  // distinct-number mode the engine tries WhatsApp first and falls back here.
  const outOfBandEscalate = deps.agentEmail || deps.loadIdentity
    ? async (email: AlertEmail, buyerJid: string) => {
        if (!deps.agentEmail) throw new Error("the agent has no email");
        await notifyEscalation({
          to: deps.agentEmail,
          agentDisplayName: deps.agentName ?? "",
          agentLocale: deps.agentLocale as "en" | "es-AR" | "pt-BR",
          buyerName: await loadBuyerName(
            await ownThread(deps.userId, buyerJid),
          ),
          ...email,
          // Locale-prefixed: the escalation email link must resolve directly
          // to [locale]/app/inbox rather than rely on the middleware cookie
          // back-fill (absent on a fresh device opening the email).
          inboxHref: `${deps.inboxBaseUrl ?? deps.appUrl ?? ""}/${deps.agentLocale}/app/inbox`,
        });
      }
    : undefined;

  // Phase 7 (Gap B): resolve the buyer's detected locale from their recent
  // inbound turns, then translate the agent's command-channel reply into it.
  // Fail-safe: translateAgentReply returns { text, translationFailed } so the
  // engine can flag outbound rows + notify the agent (H8). Runtime normalizes
  // string | structured via normalizeRelayResult.
  const translateRelay: RelayTranslator = async ({
    buyerJid,
    agentReply,
  }) => {
    const buyerLocale = await resolveBuyerLocale(
      deps.userId,
      buyerJid,
      agentMarketLocale(),
    );
    return translateAgentReply({
      agentReply,
      buyerLocale,
      llm: deps.llm,
      agentMarketLocale: agentMarketLocale(),
      onError: deps.onError,
    });
  };

  // Counts the replies the model wrote against the monthly cap a manager can
  // set for an agent. Nothing else limits them.
  const aiReplyOf = async (buyerJid: string) => ({
    ...(await resolveConversationCreditScope(deps.userId, buyerJid)),
    kind: "message" as const,
  });
  const billing = {
    preflight: async (_buyerJid: string, _resolvedListingId?: string | null) => {},
    balance: async (_buyerJid: string) => Number.MAX_SAFE_INTEGER,
    authorizeSend: async (buyerJid: string) => {
      const scope = await resolveConversationCreditScope(deps.userId, buyerJid);
      await assertWaServiceAccess(scope);
    },
    spend: async (_refId: string, _buyerJid: string) => {},
    reserve: async (refId: string, buyerJid: string): Promise<boolean> => {
      if (!deps.llm || deps.isDemo) return true;
      const reply = await aiReplyOf(buyerJid);
      const { allowed } = await countMemberUsage(reply);
      if (allowed) return true;
      await notifyMemberCapReached(reply.userId, "message");
      // The agent said yes to this one, and the model has already written it.
      return refId.startsWith("wa-approved:");
    },
    refund: async (_refId: string, buyerJid: string) => {
      if (deps.llm && !deps.isDemo) await returnMemberUsage(await aiReplyOf(buyerJid));
    },
    confirm: async (_refId: string, _buyerJid: string) => {},
    nextAttemptRef: async (refId: string) => refId,
  };

  // M2: per-buyer/day AI-reply cap, day-keyed via Redis INCR + EXPIRE. The
  // engine gates this BEFORE policy.decide (the LLM) so an over-cap buyer is
  // handed off to the human WITHOUT spending a message credit. Incremented
  // exactly once per inbound auto-mode turn that reaches the gate. Fail-open:
  // any Redis error returns true (under cap) so a hiccup never blocks a real
  // buyer — and the engine's call site also defends with `.catch(() => true)`.
  // Only wired when a command Redis client was threaded in (prod); unit tests
  // omit it → no cap. Demo mode owns its caps inside DemoConversationPolicy.
  // PIPE-08: day key is the agent's IANA calendar day (not UTC), so a BA
  // agent at 21:00 ART does not get a free extra quota burst at UTC midnight.
  const checkBuyerDailyCap = deps.isDemo
    ? undefined
    : deps.commandRedis
      ? async (buyerJid: string) => {
          try {
            // Before the model runs: a reply over the cap would not be sent.
            if (deps.llm && (await memberCapReached(await aiReplyOf(buyerJid)))) {
              await notifyMemberCapReached(deps.userId, "message");
              return false;
            }
            const [tzRow] = await db
              .select({ tz: agentProfile.timezone })
              .from(agentProfile)
              .where(eq(agentProfile.userId, deps.userId))
              .limit(1);
            const day = calendarDayInTimezone(tzRow?.tz ?? "UTC");
            const key = `wa-ai-cap:${deps.userId}:${buyerJid}:${day}`;
            const count = await deps.commandRedis!.incr(key);
            if (count === 1) await deps.commandRedis!.expire(key, 86_400);
            return count <= WA_BUYER_DAILY_CAP;
          } catch {
            return true; // fail-open
          }
        }
      : undefined;

  return new Engine({
    loadIdentity:
      deps.loadIdentity &&
      (async () => {
        const saved = await deps.loadIdentity!();
        Object.assign(deps, saved);
        return saved;
      }),
    engineHolding: async (buyer) => {
      const thread = await locateThread(deps.userId, buyer);
      if (!thread || thread.holder === deps.userId) return null;
      return {
        engine:
          (await deps.engineOf?.(thread.holder).catch((err: unknown) => {
            deps.onError?.(err);
            return null;
          })) ?? null,
      };
    },
    inThreadOf: (buyer, work) => inThreadOf(deps.userId, buyer, work),
    transport: deps.transport,
    storage,
    messages: recorder,
    policy,
    translateRelay,
    // CRM-04: flip accepting_leads from personal WhatsApp (/away, /back).
    setLeadAvailability: async (acceptingLeads) => {
      const scope = await resolveWorkspaceScope(deps.userId);
      if (scope.kind !== "organization") return "not_in_team";
      await setMemberAvailability({
        orgId: scope.orgId,
        userId: deps.userId,
        acceptingLeads,
      });
      return "ok";
    },
    interceptCommand: createOutcomeInterceptor(deps.userId),
    // A4: inject locale detection so buyerLocale is persisted on first inbound.
    // Uses the agent's market locale as the fallback prior (same as the policy)
    // so a terse first message still picks the right language.
    detectLocale: (text, prior) =>
      detectLocale(text, { priorLocale: prior ?? agentMarketLocale() }),
    storedLocale: (buyerJid) =>
      resolveBuyerLocale(deps.userId, buyerJid, agentMarketLocale()),
    // FIX 1 (CAN-SPAM): text-first opt-out detection run BEFORE the mode
    // early-return so a STOP/BAJA on an escalated/taken_over/paused thread is
    // honored (the policy's own opt-out check only runs on the 'auto' path).
    // Injected here in the DB-coupled composition layer so the Engine core
    // carries no static @reeltor/conversation dependency.
    // Demo disables the engine-level hard opt-out so STOP routes through
    // policy.decide: ConversationHandlerPolicy detects it, then
    // DemoConversationPolicy converts it to a reset. The thread stays auto;
    // demo never escalates/opts-out, so the hard path has no other purpose here.
    detectOptOut: deps.isDemo ? undefined : (text) => detectOptOut(text),
    cancelsVisit: async (buyerJid, text) =>
      isBareCancel(text) && (await hasVisitAhead(deps.userId, buyerJid)),
    // WA-c (L48): cheap dedup probe run BEFORE processInboundMedia so a
    // redelivered media message (Kapso retry / pub-sub-plus-backlog double
    // delivery) short-circuits without re-downloading the blob to R2 or
    // re-transcribing the audio via the paid LLM. Looks up whether a message with
    // this provider id already exists on this buyer's conversation — the SAME
    // (conversation, wa_message_id) the recordInbound partial-unique index dedups
    // on. The recordInbound gate remains the authoritative dedup; this only saves
    // the upstream COGS in the common redelivery case.
    isDuplicateInbound: async (buyerJid, providerMessageId) => {
      const [row] = await db
        .select({ id: messages.id })
        .from(messages)
        .innerJoin(conversations, eq(messages.conversationId, conversations.id))
        .where(
          and(
            await ownThread(deps.userId, buyerJid),
            eq(messages.waMessageId, providerMessageId),
          ),
        )
        .limit(1);
      return row !== undefined;
    },
    // B5 / WA-MEDIA-OPTOUT-CAP: download+persist inbound media (always, so the
    // inbox can render it) and transcribe audio only when the engine asks for it
    // (ctx.transcribe). The engine sets transcribe=true on the AI answer path
    // (mode 'auto', under the daily cap) AND for voice opt-out detection on a
    // non-terminal thread; it sets false for an over-cap, non-opt-out audio turn
    // so we never pay for that transcription. Wired here in the already-DB/R2-
    // coupled composition layer so the Engine core stays free of any R2/LLM
    // dependency. Fail-soft: downloadAndStoreMedia/transcribeAudio return null on
    // any error and never throw.
    processInboundMedia: async (media, ctx) => {
      const kind = media.kind;
      if (kind !== "audio" && kind !== "image" && kind !== "document") {
        return { transcript: null, description: null, persisted: null };
      }

      let liveSettings: {
        STT_BASE_URL?: string;
        STT_API_KEY?: string;
        STT_MODEL?: string;
      } = {};
      try {
        if (typeof getSettings === "function") {
          liveSettings = await getSettings([
            "STT_BASE_URL",
            "STT_API_KEY",
            "STT_MODEL",
          ]);
        }
      } catch {
        // Fall back to process.env cleanly when DB settings are unavailable.
      }

      const mediaId =
        "mediaId" in media &&
        typeof (media as { mediaId?: unknown }).mediaId === "string"
          ? (media as { mediaId: string }).mediaId
          : null;

      let stored: StoredMedia | null = null;
      if (media.url) {
        stored = await downloadAndStoreMedia({
          userId: deps.userId,
          kind,
          url: media.url,
          mimeType: media.mimeType,
          sizeBytes: media.sizeBytes,
          // Compliance-only voice inspection must be bounded by the same actual
          // byte cap and timeout, but must not leave an unreferenced R2 object
          // when the denied non-STOP inbound is intentionally not recorded.
          ...(ctx.complianceOnly ? { put: async () => {} } : {}),
        });
      } else if (mediaId && (ctx.downloadMedia ?? deps.transport.downloadMedia)) {
        // Meta Cloud API and Telegram emit `media.url = null` + `media.mediaId`,
        // requiring a 2-step authenticated download via the active transport.
        try {
          if (
            typeof media.sizeBytes !== "number" ||
            !Number.isFinite(media.sizeBytes) ||
            media.sizeBytes <= MAX_INBOUND_MEDIA_BYTES
          ) {
            const downloaded = await (ctx.downloadMedia
              ? ctx.downloadMedia(mediaId)
              : deps.transport.downloadMedia!(mediaId));
            const buf = downloaded.buffer;
            if (buf.length > 0 && buf.length <= MAX_INBOUND_MEDIA_BYTES) {
              const effectiveMime = downloaded.mimeType ?? media.mimeType;
              const ext = effectiveMime?.includes("ogg") || effectiveMime?.includes("opus")
                ? "ogg"
                : effectiveMime?.includes("mpeg") || effectiveMime?.includes("mp3")
                  ? "mp3"
                  : effectiveMime?.includes("png")
                    ? "png"
                    : effectiveMime?.includes("webp")
                      ? "webp"
                      : effectiveMime?.includes("jpeg") || effectiveMime?.includes("jpg")
                        ? "jpg"
                        : effectiveMime?.includes("pdf")
                          ? "pdf"
                          : "bin";
              const r2Key = `wa-media/${deps.userId}/${randomUUID()}.${ext}`;
              if (!ctx.complianceOnly) {
                await putObject(
                  r2Key,
                  buf,
                  effectiveMime ?? "application/octet-stream",
                );
              }
              stored = {
                kind,
                r2Key,
                mimeType: effectiveMime,
                sizeBytes: buf.length,
                bytes: buf,
              };
            }
          }
        } catch {
          stored = null;
        }
      } else {
        return { transcript: null, description: null, persisted: null };
      }

      let transcript: string | null = null;
      if (stored && kind === "audio" && ctx.transcribe) {
        const sttBaseUrl = (
          liveSettings.STT_BASE_URL ?? process.env.STT_BASE_URL ?? ""
        ).trim();
        const sttApiKey = (
          liveSettings.STT_API_KEY ?? process.env.STT_API_KEY ?? ""
        ).trim();
        const sttModel = (
          liveSettings.STT_MODEL ?? process.env.STT_MODEL ?? ""
        ).trim();
        const sttEnv = {
          ...(sttBaseUrl ? { STT_BASE_URL: sttBaseUrl } : {}),
          ...(sttApiKey ? { STT_API_KEY: sttApiKey } : {}),
        };
        if (isSttConfigured(sttEnv)) {
          const t = await transcribeAudio({
            buffer: stored.bytes,
            mimeType: stored.mimeType ?? media.mimeType,
            ...(sttBaseUrl ? { baseUrl: sttBaseUrl } : {}),
            ...(sttApiKey ? { apiKey: sttApiKey } : {}),
            ...(sttModel ? { model: sttModel } : {}),
          });
          transcript = t?.text ?? null;
        }
      }

      let description: string | null = null;
      if (
        stored &&
        (kind === "image" || kind === "document") &&
        ctx.describe &&
        isDescribableMimeType(stored.mimeType)
      ) {
        const visionCfg = await resolveLlmConfigAsync("vision");
        const visionReady =
          visionCfg.apiKey.length > 0 ||
          (visionCfg.baseUrl.length > 0 && isLocalBaseUrl(visionCfg.baseUrl));
        if (visionReady) {
          if (isOpenRouterBaseUrl(visionCfg.baseUrl) && visionCfg.apiKey) {
            description = await describeInboundMedia({
              bytes: stored.bytes,
              mimeType: stored.mimeType,
              lang: localeToLang(deps.agentLocale),
              apiKey: visionCfg.apiKey,
              model:
                process.env.OPENROUTER_VISION_MODEL ??
                visionCfg.model ??
                "google/gemini-2.5-flash",
            });
          } else if (stored.mimeType?.startsWith("image/")) {
            try {
              const visionClient = new OpenAiCompatibleClient({
                role: "vision",
                baseUrl: visionCfg.baseUrl,
                apiKey: visionCfg.apiKey,
                model: visionCfg.model,
                jsonMode: visionCfg.jsonMode,
                timeoutMs: 12_000,
                maxAttempts: 1,
                totalDeadlineMs: 15_000,
              });
              const dataUrl = `data:${stored.mimeType};base64,${stored.bytes.toString("base64")}`;
              const visionRes = await visionClient.complete({
                system:
                  "Briefly describe this image sent by a real estate buyer in 1–2 concise factual sentences.",
                user: [{ type: "image_url", image_url: { url: dataUrl } }],
                temperature: 0.1,
                maxTokens: 120,
              });
              const text = visionRes.text.trim();
              if (text.length > 0) description = text;
            } catch {
              description = null;
            }
          }
        }
      }

      const persisted =
        stored && !ctx.complianceOnly
          ? {
              kind: stored.kind,
              r2Key: stored.r2Key,
              mimeType: stored.mimeType,
              sizeBytes: stored.sizeBytes,
              ...(transcript ? { transcript } : {}),
              ...(description ? { description } : {}),
            }
          : null;
      return { transcript, description, persisted };
    },
    routerContext: {
      agentUserId: deps.userId,
      agentPersonalJid: deps.agentPersonalJid,
      agentWorkOwnJid: deps.agentWorkOwnJid,
    },
    agentLocale: deps.agentLocale,
    agentTimezone: deps.agentTimezone ?? null,
    maxBuyerMediaPerTurn: MAX_BUYER_MEDIA_PER_TURN,
    resolveShortlistCards: async (_buyerJid, max, locale) => {
      const [profile] = await db
        .select({ enabled: agentProfile.interactiveCarouselEnabled })
        .from(agentProfile)
        .where(eq(agentProfile.userId, deps.userId))
        .limit(1);
      if (!profile?.enabled || !deps.appUrl) return [];
      const scope = await resolveWorkspaceScope(deps.userId);
      const rows = await db
        .select()
        .from(listings)
        .where(
          and(
            actorRecordPredicate(scope, listings),
            // Each card links to the public page, which only these have.
            excludeSamplesAndDrafts(listings),
            isNotNull(listings.publicSlug),
          ),
        )
        .orderBy(asc(listings.createdAt))
        .limit(max);

      // Locale-prefixed public listing URL. `/p/[slug]` lives under [locale] in
      // the App Router, so a bare /p/... would 404 for a buyer whose browser
      // carries no locale cookie. Buyer language first, agent market locale
      // second: never a hardcoded market.
      const uiLocale = locale
        ? chatToCatalogLocale(locale)
        : deps.agentLocale;
      const cards: CarouselCard[] = [];
      for (const row of rows.map(projectPublic)) {
        const photos = await listPublicPhotos(row.id, 1);
        const cover = photos[0]?.url;
        if (!cover) continue; // a card with no image is not a card
        const label = rosterLabel(row, uiLocale);
        const price =
          row.priceCents !== null
            ? ` · ${row.currency} ${Math.round(row.priceCents / 100).toLocaleString(uiLocale)}`
            : "";
        cards.push({
          headerKind: "image",
          headerUrl: cover,
          bodyText: `${label}${price}`.slice(0, CAROUSEL_CARD_BODY_MAX_CHARS),
          ctaLabel: CAROUSEL_CTA_LABEL[deps.agentLocale],
          ctaUrl: `${deps.appUrl.replace(/\/+$/, "")}/${uiLocale}/p/${row.publicSlug}`,
        });
      }
      return cards;
    },
    appendAgentNote: async (buyerJid, note) => {
      const scope = await resolveWorkspaceScope(deps.userId);
      const orgId = workspaceOrgId(scope);
      const identity =
        orgId === null
          ? and(eq(leads.userId, deps.userId), sql`${leads.orgId} IS NULL`)
          : eq(leads.orgId, orgId);
      const [byAddress] = await db
        .select()
        .from(leads)
        .where(and(identity, eq(leads.buyerJid, buyerJid)))
        .limit(1);
      if (!byAddress) return false;
      const lead = await followMergedLead(db, byAddress);
      const [profile] = await db
        .select({ tz: agentProfile.timezone })
        .from(agentProfile)
        .where(eq(agentProfile.userId, deps.userId))
        .limit(1);
      const stamped = `[${noteTime(new Date(), profile?.tz ?? null)}] ${note}`;
      // Newest-last, and bounded: keep the trailing 4000 characters so a chatty
      // agent can never grow one jsonb value without limit.
      const rows = await db
        .update(leads)
        .set({
          preferences: sql`jsonb_set(
            COALESCE(${leads.preferences}, '{}'::jsonb),
            '{agentNotes}',
            to_jsonb(right(
              CASE
                WHEN COALESCE(${leads.preferences}->>'agentNotes', '') = ''
                  THEN ${stamped}
                ELSE (${leads.preferences}->>'agentNotes') || E'\n' || ${stamped}
              END, 4000)),
            true
          )`,
          lastUpdatedAt: new Date(),
        })
        .where(eq(leads.id, lead.id))
        .returning({ id: leads.id });
      return rows.length > 0;
    },
    synthesizeVoiceReply: async ({ text, buyerLocale }) => {
      // The key can be set from Settings -> Integrations, not only in the env.
      const apiKey = (await getSettings(['ELEVENLABS_API_KEY'])).ELEVENLABS_API_KEY;
      if (!apiKey) return null;
      const [profile] = await db
        .select({
          enabled: agentProfile.voiceRepliesEnabled,
          cap: agentProfile.voiceReplyDailyCap,
        })
        .from(agentProfile)
        .where(eq(agentProfile.userId, deps.userId))
        .limit(1);
      if (!profile?.enabled) return null;
      const cap = profile.cap ?? DEFAULT_VOICE_REPLY_DAILY_CAP;
      if (cap <= 0) return null;
      // Per-workspace per-day ceiling on a PAID generation. Unlike the buyer
      // reply cap this fails CLOSED: if Redis is unavailable we cannot know how
      // much we already spent, and falling back to a text reply costs the agent
      // nothing.
      try {
        const day = new Date().toISOString().slice(0, 10);
        const key = `wa-voice-cap:${deps.userId}:${day}`;
        const used = await deps.commandRedis?.incr(key);
        if (used === undefined) return null;
        if (used === 1) await deps.commandRedis?.expire(key, 172_800);
        if (used > cap) return null;
      } catch {
        return null;
      }
      const asset = await synthesizeVoiceReply({
        text,
        // Prefer the BUYER's detected language over the agent's market locale:
        // the voice must match who is listening.
        locale: buyerLocale ?? deps.agentLocale,
        userId: deps.userId,
        apiKey,
      });
      return asset ? { url: asset.url } : null;
    },
    agentName: deps.agentName,
    aiName: deps.aiName ?? null,
    // Gap J (WhatsApp half): sign buyer-facing relays with the agent's display
    // name so the buyer sees the agent speaking, not a generic brand.
    signRelaysWithAgentName: true,
    appUrl: deps.appUrl,
    outOfBandEscalate,
    // ESC-1: a distinct personal number is configured (sameNumberMode=false) →
    // prefer notifying the agent on WhatsApp, falling back to email. Same number
    // (sameNumberMode=true) → email only; a single number can't self-chat.
    escalateViaWhatsApp: !deps.sameNumberMode,
    escalationTemplate: deps.escalationTemplate ?? null,
    contextLabelForBuyer: deps.contextLabelForBuyer ?? (() => null),
    leadPrefsForBuyer: deps.leadPrefsForBuyer,
    // KB-1: wire the DB-backed listing-anchor resolver here, in the
    // already-DB-coupled composition layer, so the Engine itself stays free of
    // any `@reeltor/db` import. A miss (no [#slug] token, wrong agent, inactive
    // listing) resolves to null — the conversation stays unanchored.
    resolveListing: async ({ agentUserId, buyerJid, text }) => {
      const slug = extractListingSlugFromText(text);
      if (slug) return resolveListingIdFromSlug(agentUserId, slug);
      // D2: a disambiguation reply ("2" or a neighborhood name) anchors the
      // thread — but ONLY when it's still unanchored AND the agent has >1 active
      // listing (the single-active-listing path resolves itself in the lookup).
      const [conv] = await db
        .select({ id: conversations.id, listingId: conversations.listingId })
        .from(conversations)
        .where(await ownThread(agentUserId, buyerJid))
        .limit(1);
      if (!conv || conv.listingId) return null; // no conv or already anchored
      const roster = await listAgentActiveListings(agentUserId);
      if (roster.length <= 1) return null; // single-listing path handles it
      // Only an answer to the question is a choice. Otherwise "2 ambientes", or
      // the "2" that tells the agent how many are coming, would set the listing.
      const shown = await openListingQuestion(conv.id, { arriving: true });
      if (!shown || isNoneOfTheseReply(text, shown.length)) return null;
      const picked = pickedListingIndex(text, shown.length);
      if (picked === undefined) return selectListingFromReply(text, roster);
      // The numbers are those of the question, whatever was listed since.
      const id = picked === null ? null : shown[picked];
      return roster.some((r) => r.id === id) ? id! : null;
    },
    // C3: resolve up to `count` public photo URLs (cover first) for the buyer's
    // anchored listing. DB/R2-coupled, so it lives here in the composition layer
    // — the Engine core carries no @reeltor/db / @reeltor/pipeline dependency.
    // Returns [] when the conversation has no anchored listing or the listing
    // has no public, publicly-resolvable photos (→ the engine escalates).
    resolveListingPhotos: async (buyerJid, count, about) => {
      if (count <= 0) return [];
      const listingId =
        about ?? (await resolveAnchoredListingId(deps.userId, buyerJid));
      if (!listingId) return [];
      // Mirror the public gallery (services.ts): only isPublic photos, cover
      // first by orderIndex, preferring the touched-up render when present.
      if (!deps.isDemo) return listPublicPhotos(listingId, count);
      const all = await listPublicPhotos(listingId);
      if (all.length === 0) return [];

      // Demo: send a fuller batch and ADVANCE a per-buyer cursor so a repeated
      // "got other photos?" surfaces different shots instead of re-sending the
      // same first two (the reported bug). The window wraps around the gallery.
      // Fail-soft: any Redis hiccup just starts from the top (cursor=1).
      const batch = Math.min(DEMO_PHOTO_BATCH, all.length);
      let n = 1;
      try {
        const key = `wa-demo-photo-rot:${deps.userId}:${buyerJid}`;
        n = (await deps.commandRedis?.incr(key)) ?? 1;
        if (n === 1) await deps.commandRedis?.expire(key, 86_400);
      } catch {
        n = 1;
      }
      const start = ((n - 1) * batch) % all.length;
      const rotated = [...all.slice(start), ...all.slice(0, start)];
      return rotated.slice(0, batch);
    },
    // Cover photo per picked listing, capped at 3. Mirrors listPublicPhotos so
    // the same visibility rules apply as the single-listing photo send.
    resolvePortfolioPhotos: async (listingIds, buyerLocale) => {
      const out: Array<{ url: string; caption: string }> = [];
      for (const id of listingIds.slice(0, 3)) {
        const photos = await listPublicPhotos(id, 1);
        const cover = photos[0];
        if (!cover) continue;
        const [row] = await db
          .select()
          .from(listings)
          .where(eq(listings.id, id))
          .limit(1);
        // Named as in the text beside it: no hidden field, and never the slug.
        out.push({
          url: cover.url,
          caption: row ? publicListingTitle(projectPublic(row), buyerLocale) : "",
        });
      }
      return out;
    },
    // Lane C: resolve the listing's ready AI video for the buyer's locale
    // (any-ready fallback). Wired for ALL agents now — the real path proposes
    // it to the agent on a video-intent message (engine `propose_video`), and
    // sends it metered (1 message credit) on the agent's OK. Demo still emits
    // `send_video` for the instant headline moment (DemoConversationPolicy
    // short-circuits before realPolicy.decide, so propose_video never surfaces
    // in the demo). Returns null when the thread has no anchored listing or the
    // listing has no ready, publicly-resolvable video.
    resolveListingVideo: async (buyerJid, locale, about) => {
      const listingId =
        about ?? (await resolveAnchoredListingId(deps.userId, buyerJid));
      if (!listingId) return null;
      const rows = await db
        .select({
          key: videos.outputMasterR2Key,
          whatsappKey: videos.r2KeyWhatsapp,
          language: videos.language,
        })
        .from(videos)
        .where(
          and(
            eq(videos.listingId, listingId),
            eq(videos.status, "ready"),
            sql`${videos.outputMasterR2Key} is not null`,
          ),
        );
      if (rows.length === 0) return null;
      const pick = rows.find((r) => r.language === locale) ?? rows[0]!;
      const key = pickDeliverableVideoKey({
        masterKey: pick.key,
        whatsappKey: pick.whatsappKey,
      });
      const url = key ? await channelMediaUrl(key) : null;
      return url ? { url } : null;
    },
    noModel: deps.llm === null,
    // PRODUCT.md compliance: AI replies look human-cadence (1–3s jitter).
    jitter: HUMAN_CADENCE_JITTER,
    onBuyerHandled: async ({ buyerJid }) => {
      // Extract the lead, then recompute its listing matches so they're ready
      // the moment the agent opens the lead. Match failures are isolated so
      // they never break the reply path; extraction errors still propagate to
      // the Engine's onSideEffectError (unchanged behaviour).
      await runLeadSideEffects(buyerJid, {
        userId: deps.userId,
        extract: (jid) => extractor.extract(jid),
        match: (userId, lead) =>
          rankListingsForLead(userId, lead, { persist: true, limit: 10 }),
        onError: deps.onError,
      });
    },
    onSideEffectError: deps.onError ?? (() => {}),
    usageWarning,
    billing,
    checkBuyerDailyCap,
    debounce: deps.debounce,
    // A2: deferred off-hours escalation producer. Omit → always ping immediately.
    enqueueDeferredEscalation: deps.enqueueDeferredEscalation,
    threadListing: (buyerJid) => resolveAnchoredListingId(deps.userId, buyerJid),
  });
}

/** For a notice that must go out either way: a failed lookup is no name. */
export async function loadBuyerName(
  thread: SQL | undefined,
): Promise<string | null> {
  const rows = await db
    .select({ name: conversations.buyerName })
    .from(conversations)
    .where(thread)
    .limit(1)
    .catch(() => []);
  return rows[0]?.name ?? null;
}

/** The agent's thread with this buyer in the workspace at hand. */
async function ownThread(userId: string, buyerJid: string) {
  return and(
    actorRecordPredicate(await resolveWorkspaceScope(userId), conversations),
    eq(conversations.buyerJid, buyerJid),
  );
}

/** "La 2", "number 2", not "2 baños". */
const SAYS_A_NUMBER =
  /(?<!\p{L})(?:la|el|a|o|the|opci[oó]n|op[cç][aã]o|option|n[uú]mero|number)\s+#?\d(?!\d|\s*(?:de|da|do)(?!\p{L}))/iu;

/**
 * The listing the buyer asks to visit: moves the thread to it, or returns the
 * ones it could be, for us to ask.
 */
async function followNamedListing(
  userId: string,
  buyerJid: string,
  ownWords: string,
): Promise<FollowedListing> {
  const stay = { moved: false };
  // The link they tapped says which one they mean.
  if (extractListingSlugFromText(ownWords)) return stay;
  const [conv] = await db
    .select({ id: conversations.id, listingId: conversations.listingId })
    .from(conversations)
    .where(await ownThread(userId, buyerJid))
    .limit(1);
  if (!conv?.listingId) return stay;
  const roster = await listingsToName(userId, conv.listingId);
  const question = await visitQuestionAnswer(conv.id, ownWords, roster);
  if (question === "none") return { moved: false, none: true };
  const answered = question?.picked ?? [];
  if (answered.length === 0 && !detectViewingIntent(ownWords)) {
    // A number we cannot place is still an answer: "I'd say the 2, no?"
    return question && SAYS_A_NUMBER.test(ownWords)
      ? { moved: false, unclear: question.asked }
      : stay;
  }
  let suggestion = answered.length > 0 ? null : await lastSuggestion(conv.id);
  if (
    suggestion &&
    !suggestion.justNow &&
    backToCurrent(suggestion.since, roster, conv.listingId, suggestion.ids)
  ) {
    suggestion = null;
  }
  const meant = answered.length > 0
    ? answered
    : otherListingsMeant(
        ownWords,
        roster,
        conv.listingId,
        suggestion?.ids ?? [],
        suggestion?.justNow,
      );
  if (meant.length === 0 && question && !namesThisOne(ownWords)) {
    // A visit, but to which one is still open: ask again.
    return { moved: false, unclear: question.asked };
  }
  if (meant.length > 1) {
    const ids = [...new Set([...meant, conv.listingId])];
    return { moved: false, unclear: ids.map((id) => roster.find((r) => r.id === id)!) };
  }
  const listingId = meant[0];
  if (!listingId) return stay;
  // They picked the one we were talking about.
  if (listingId === conv.listingId) return { moved: true };
  const moved = await db
    .update(conversations)
    .set({ listingId })
    .where(
      and(
        eq(conversations.id, conv.id),
        // Unless they tapped a listing's button meanwhile.
        eq(conversations.listingId, conv.listingId),
      ),
    )
    .returning({ id: conversations.id });
  return { moved: moved.length > 0 };
}

/**
 * What a buyer picks when "a visit to which one?" was our last question. Several
 * when they name an area that two of them share. Null when
 * the question is not open, "none" when it is none of them.
 */
async function visitQuestionAnswer(
  conversationId: string,
  text: string,
  roster: ActiveListingSummary[],
): Promise<{ picked: string[]; asked: ActiveListingSummary[] } | "none" | null> {
  const open = await openChoice(conversationId);
  if (open?.choices.of !== "listings" || !open.choices.toVisit || open.askedSince) {
    return null;
  }
  const shown = open.choices.ids;
  if (isNoneOfTheseReply(text, shown.length)) return "none";
  const asked = shown.flatMap((id) => roster.find((r) => r.id === id) ?? []);
  const picked = pickedListingIndex(text, shown.length);
  const named =
    picked === undefined
      ? listingsNamedIn(text, asked)
      : // The numbers are those of the question, whatever was listed since.
        asked.filter((r) => picked !== null && r.id === shown[picked]);
  return { picked: named.map((r) => r.id), asked };
}

/** Whether the buyer of this chat has a visit ahead. */
async function hasVisitAhead(userId: string, buyerJid: string): Promise<boolean> {
  const [conv] = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(await ownThread(userId, buyerJid))
    .limit(1);
  return conv ? (await upcomingVisit(conv.id)) !== null : false;
}

/** The listings a number stands for, while "which property?" waits for one. */
async function openListingQuestion(
  conversationId: string,
  when?: { arriving: boolean },
): Promise<string[] | null> {
  const open = await openChoice(conversationId, when);
  return open?.choices.of === "listings" && !open.askedSince
    ? open.choices.ids
    : null;
}

/**
 * WA-f (L34): the WhatsApp AI viewing gate. Returns true ONLY when the listing
 * both `acceptsViewings` AND is `status='active'`, matching the public web
 * routes (GET /slots and POST /viewings both require active + acceptsViewings).
 * Before this, the wa-runner checked `acceptsViewings` alone, so the gate
 * semantics differed by channel and any future caller that resolved an inactive
 * (draft/sold/rented/held) listing could let the AI offer and book a viewing on
 * it. Returns false on a null id or any miss. Exported for direct test coverage.
 */
export async function listingAcceptsActiveViewings(
  listingId: string | null,
): Promise<boolean> {
  if (!listingId) return false;
  const [row] = await db
    .select({
      a: listings.acceptsViewings,
      isPublished: listings.isPublished,
      isSample: listings.isSample,
      isDemo: listings.isDemo,
    })
    .from(listings)
    .where(and(eq(listings.id, listingId), eq(listings.status, "active")))
    .limit(1);
  if (!row?.a) return false;
  if (row.isSample || row.isDemo || !row.isPublished) return false;
  return true;
}

/**
 * Resolve the listing id a buyer thread is anchored to (following the
 * single-active-listing fallback in resolveConversationListing). Returns null
 * when there is no conversation or no resolvable listing. Shared by the photo
 * and video resolvers so both agree on "which listing is this buyer about".
 */
async function resolveAnchoredListingId(
  userId: string,
  buyerJid: string,
): Promise<string | null> {
  const [conv] = await db
    .select({ listingId: conversations.listingId })
    .from(conversations)
    .where(await ownThread(userId, buyerJid))
    .limit(1);
  if (!conv) return null;
  const resolved = await resolveConversationListing(userId, conv.listingId);
  return resolved?.id ?? null;
}

/**
 * Mirror the public gallery (services.ts): only isPublic photos, cover first by
 * orderIndex, preferring the touched-up render when present. Without `limit`
 * returns ALL such photos (the demo rotates a window over them). Drops rows
 * whose key has no resolvable public URL.
 */
async function listPublicPhotos(
  listingId: string,
  limit?: number,
): Promise<Array<{ url: string; aiEnhanced: boolean }>> {
  const query = db
    .select({
      r2Key: sql<string>`coalesce(${listingPhotos.touchedUpR2Key}, ${listingPhotos.r2Key})`,
      aiEnhanced: sql<boolean>`${listingPhotos.touchedUpR2Key} is not null`,
    })
    .from(listingPhotos)
    .where(
      and(
        eq(listingPhotos.listingId, listingId),
        eq(listingPhotos.isPublic, true),
      ),
    )
    .orderBy(asc(listingPhotos.orderIndex));
  const rows = await (limit === undefined ? query : query.limit(limit));
  const photos = await Promise.all(
    rows.map(async (r) => ({
      url: await channelMediaUrl(r.r2Key),
      aiEnhanced: r.aiEnhanced,
    })),
  );
  return photos.filter(
    (p): p is { url: string; aiEnhanced: boolean } => p.url !== null,
  );
}

const BUYER_LOCALE_HISTORY_LIMIT = 8;

/**
 * Phase 7 (Gap B): determine the buyer's chat locale for relay translation.
 *
 * Prefers the locale persisted on the conversation row (`buyer_locale`, set
 * once by the buyer-facing handler) and otherwise re-detects it from the
 * buyer's recent inbound turns, with the agent's market locale as the prior so
 * a thread with only terse acks still resolves sensibly. Falls back to the
 * agent's market locale when the buyer has no stored messages.
 */
async function resolveBuyerLocale(
  userId: string,
  buyerJid: string,
  agentMarketLocale: ChatLocale,
): Promise<ChatLocale> {
  const [conv] = await db
    .select({ id: conversations.id, buyerLocale: conversations.buyerLocale })
    .from(conversations)
    .where(await ownThread(userId, buyerJid))
    .limit(1);
  if (!conv) return agentMarketLocale;

  if (isChatLocale(conv.buyerLocale)) {
    return conv.buyerLocale;
  }

  const rows = await db
    .select({ bodyText: messages.bodyText, aiMeta: messages.aiMeta })
    .from(messages)
    .where(
      and(eq(messages.conversationId, conv.id), eq(messages.direction, "in")),
    )
    // The most recent turns, oldest first: a buyer who switched language is
    // answered in the language they write now.
    .orderBy(desc(messages.createdAt))
    .limit(BUYER_LOCALE_HISTORY_LIMIT);
  rows.reverse();

  const buyerTurns = rows
    .map(buyerOwnWords)
    .filter((t) => t.trim().length > 0);
  if (buyerTurns.length === 0) return agentMarketLocale;

  const latest = buyerTurns[buyerTurns.length - 1]!;
  return detectLocale(latest, {
    history: buyerTurns.slice(0, -1),
    priorLocale: agentMarketLocale,
  });
}

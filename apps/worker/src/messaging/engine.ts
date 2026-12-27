import type { Locale } from "@reeltor/i18n";
import {
  formatEscalationSummary,
  formatFirstContactPrefix,
  formatHoldingMessage,
  formatNoInventoryHoldingMessage,
} from "./formatter";
import { parseAgentReply } from "./parser";
import { getMessages } from "@reeltor/i18n";
import { classifyEvent, type RouterContext } from "./router";
import { transition, type ConversationMode } from "./state-machine";
import type { ConversationStorage } from "./storage";
import type { MessageRecorder } from "./message-recorder";
import type { EscalationPolicy, PolicyDecision } from "./policy";
import {
  CAROUSEL_MAX_CARDS,
  CAROUSEL_MIN_CARDS,
  type CarouselCard,
} from "@reeltor/messaging";
import type { InboundMedia, WhatsappTransport } from "./transport/index";
import { jidToE164 } from "./transport/index";
import {
  generateReplyToken,
  extractReplyToken,
  isApprovalReply,
} from "./reply-token";
import {
  applyJitter,
  HUMAN_CADENCE_JITTER,
  type JitterConfig,
} from "./engine-jitter";
import { createKeyedMutex } from "./serialize";
import { createBuyerDebouncer, type BuyerDebouncer } from "./debounce-coalesce";
import { MEDIA_SEND_STRINGS } from "./media-send-strings";
import { isOutsideWindowError } from "./outside-window";
import { flattenTemplateBodyParam } from "./escalation-template";

/** Agent-facing note when AI escalates because there is no Active inventory. */
const NO_ACTIVE_LISTING_NOTE: Record<Locale, string> = {
  en: "⚠ No Active listing — set a listing status to Active so I can answer buyers.",
  "es-AR":
    "⚠ No hay listado Activo — pasá uno a Activo para que pueda responder compradores.",
  "pt-BR":
    "⚠ Nenhum anúncio Ativo — defina um como Ativo para eu responder compradores.",
};

/**
 * Meta starts billing service messages per message on 2026-10-01, so a turn
 * that emits five bubbles costs five times a turn that emits one · and it reads
 * as botty. Every buyer-facing TEXT branch in handleBuyer already sends exactly
 * one bubble and returns; the only multi-bubble path is the send_photos batch,
 * which this bounds. A caption is not a bubble: it rides on the image message.
 */
const DEFAULT_MAX_BUYER_MEDIA_PER_TURN = 3;

export interface UsageWarningCheck {
  /**
   * Called after each buyer message is handled. The implementation should
   * check the message credit balance, and if <= 20% remaining (and not
   * already warned this period), fire the warning email.
   */
  checkAndWarn: (buyerJid: string) => Promise<void>;
}

/** Best-effort analytics after a confirmed AI outbound (answer/photos/etc.). */
export type OnAiReplySent = () => Promise<void>;

export { HUMAN_CADENCE_JITTER, type JitterConfig };

/**
 * Map a conversation/buyer ChatLocale ('es'|'en'|'pt') to an i18n catalog
 * Locale ('es-AR'|'pt-BR'|'en'). Mirrors the helper in conversation-policy.ts /
 * the conversation package; defined locally so the engine core takes on no new
 * dependency. Used to render buyer-facing copy (e.g. the ESC-3 holding message)
 * in the BUYER's language rather than the agent's market locale (bug #4).
 */
function chatToCatalogLocale(locale: "es" | "en" | "pt"): Locale {
  if (locale === "es") return "es-AR";
  if (locale === "pt") return "pt-BR";
  return "en";
}

/**
 * A2: per-locale hint appended to the draft message sent to the agent on a
 * suggest-mode turn. Tells the agent how to approve or override.
 */
const APPROVAL_HINT: Record<Locale, string> = {
  "es-AR": "Respondé OK para enviar, o escribí tu propia respuesta.",
  "pt-BR": "Responda OK para enviar, ou escreva sua própria resposta.",
  en: "Reply OK to send, or type your own reply.",
};

/**
 * Lane C: SOH-byte sentinel (U+0001) prefixed onto `conversations.pending_draft`
 * when the parked approval is a VIDEO SEND proposal (vs a text draft). PostgreSQL
 * text columns reject U+0000 (NUL) but accept all other code points; U+0001 is
 * valid in PG and is never produced by LLM conversational output, so the OK path
 * can disambiguate unambiguously by testing startsWith(VIDEO_PENDING_PREFIX).
 */
const VIDEO_PENDING_PREFIX = "\x01reeltor:video\x01";

/**
 * B5: the persisted-media row written to `messages.media` (jsonb). A structural
 * interface kept local to the engine so the core carries no `@reeltor/db` or
 * `@reeltor/pipeline` (R2) dependency — the DB/R2-coupled implementation lives
 * behind the injected `processInboundMedia` hook (wired in `buildAgentEngine`).
 */
export interface PersistedMedia {
  kind: "audio" | "image" | "document";
  r2Key: string;
  mimeType: string | null;
  sizeBytes: number | null;
  /** Present only when audio was transcribed (AI-handled inbound). */
  transcript?: string;
  /** Present when a buyer-sent image/document was described for the AI. */
  description?: string;
}

/** ESC-2: don't re-ping the agent's personal channel more than once per window. */
export const ESCALATION_COOLDOWN_MS = 5 * 60 * 1000;

export type ContextLabelForBuyer = (
  buyerJid: string,
) => string | null | Promise<string | null>;

/**
 * KB-1: resolves the listing anchor for an inbound buyer message. Given the
 * agent's user id and the raw message text, returns the active listing id the
 * `[#slug]` prefill token points to, or null on any miss (no token, wrong
 * agent, inactive/unknown listing).
 *
 * Injected — NOT imported — so the engine stays free of any `@reeltor/db`
 * dependency. The DB-touching implementation (`extractListingSlugFromText` +
 * `resolveListingIdFromSlug` from `./listing-anchor`) is wired in the
 * composition layer (`buildAgentEngine`), which is already DB-coupled. Pure
 * in-memory unit tests can omit it (→ unanchored) or stub it.
 */
export type ListingAnchorResolver = (input: {
  agentUserId: string;
  buyerJid: string;
  text: string;
}) => Promise<string | null>;

/**
 * Phase 7 (Gap B): translates the agent's plain-language command-channel reply
 * into the originating buyer's detected locale before it is relayed onto the
 * buyer's thread. Injected — NOT imported — so the engine carries no static
 * `@reeltor/conversation` (LLM) or `@reeltor/db` (buyer-locale lookup)
 * dependency; the DB+LLM-coupled implementation is wired in `buildAgentEngine`.
 *
 * Implementations MUST be fail-safe: on any error (LLM 5xx / timeout) they
 * should return the agent's ORIGINAL text rather than throw — a relay in the
 * agent's language beats dropping the reply. Prefer the structured result so
 * the engine can flag the outbound row + notify the agent when translation
 * failed (H8/5.2). A bare string is still accepted (legacy / test stubs).
 * When omitted, the engine relays the agent's text verbatim.
 */
export type RelayTranslatorResult =
  | string
  | { text: string; translationFailed?: boolean };

export type RelayTranslator = (input: {
  buyerJid: string;
  agentReply: string;
}) => Promise<RelayTranslatorResult>;

/** Normalize string | structured relay translator results. */
function normalizeRelayResult(result: RelayTranslatorResult): {
  text: string;
  translationFailed: boolean;
} {
  if (typeof result === "string") {
    return { text: result, translationFailed: false };
  }
  return {
    text: result.text,
    translationFailed: Boolean(result.translationFailed),
  };
}

export interface EngineOptions {
  transport: WhatsappTransport;
  storage: ConversationStorage;
  policy: EscalationPolicy;
  routerContext: RouterContext;
  agentLocale: Locale;
  /** IANA timezone for escalation header clock; optional. */
  agentTimezone?: string | null;
  contextLabelForBuyer: ContextLabelForBuyer;
  /**
   * ESC-4: resolves the buyer's extracted preferences for the escalation
   * summary's compact preference line. Injected (not imported) so the engine
   * keeps no static `@reeltor/db` dependency. MUST be fail-safe at the call
   * site: a throw degrades to "no preference line", never a lost escalation.
   */
  leadPrefsForBuyer?: (
    buyerJid: string,
  ) => Promise<import('./lead-prefs-drizzle').EscalationPrefs | null>;
  clock?: () => Date;
  /**
   * Human-cadence outbound jitter applied ONLY to AI-generated replies
   * (kind=answer). Escalation, opt-out ack, and agent relay are unjittered
   * — they're system messages or pass-throughs.
   */
  jitter?: JitterConfig;
  /**
   * Optional transcript persistence. When provided, inbound buyer messages,
   * outbound AI replies, agent relays, and escalation summaries are written
   * to the database so the AI history loader and lead extractor see them.
   * Omit for unit tests that don't care about persistence.
   */
  messages?: MessageRecorder;
  /**
   * KB-1: optional listing-anchor resolver. When provided, the engine resolves
   * the `[#slug]` prefill token to an active listing id BEFORE recording the
   * inbound and passes it through `recordInbound` meta. Omit (or return null)
   * to leave the conversation unanchored. Injected so the engine has no static
   * `@reeltor/db` dependency — see `ListingAnchorResolver`.
   */
  resolveListing?: ListingAnchorResolver;
  /**
   * Phase 7 (Gap B): translates the agent's command-channel relay into the
   * buyer's detected locale. See RelayTranslator. Omit → relay text verbatim.
   */
  translateRelay?: RelayTranslator;
  /**
   * Side-effect hook invoked after each buyer message is fully handled
   * (whether answered or escalated). Use this for lead extraction or
   * other downstream writes. Errors are logged via `onSideEffectError`
   * but do not block the buyer flow.
   */
  onBuyerHandled?: (input: { buyerJid: string; text: string }) => Promise<void>;
  onSideEffectError?: (err: unknown) => void;
  /**
   * Command-channel pre-processor. Runs BEFORE resolveCommandTarget, which is
   * the point: an answer to the post-viewing prompt ("1", "no vino") is about a
   * VIEWING, not about a buyer thread, so it must not be routed at a buyer or
   * bounce off the "which thread?" nudge. Return true to consume the message.
   * Any throw is caught by the caller's error sink and the message falls
   * through to the normal command path.
   */
  interceptCommand?: (text: string) => Promise<boolean>;
  /**
   * Optional usage warning hook. When provided, fires after each buyer
   * message to check if the agent's message credits are <= 20% remaining.
   */
  usageWarning?: UsageWarningCheck;
  /**
   * Fired once per confirmed AI outbound that actually reached the buyer
   * (after send succeeds). Used for first_ai_reply funnel analytics.
   */
  onAiReplySent?: OnAiReplySent;
  /**
   * Agent display name used to personalise the buyer-facing holding message
   * on escalation (ESC-3). Empty string degrades gracefully.
   */
  agentName?: string;
  /**
   * 0115: assistant display name for the first-contact disclosure prefix
   * (disambiguation / holding). Null/absent → unnamed disclosure.
   */
  aiName?: string | null;
  /**
   * Gap J (WhatsApp half): when true, buyer-facing relays of the agent's
   * command-channel reply are signed with the agent's display name (e.g.
   * "…\n— Carlos") so the buyer sees the agent — not a generic "Realtor" —
   * speaking. Default false (no signature) to preserve legacy behaviour and
   * because the AI's first-contact line already identifies the agent. The
   * signature is appended ONCE and skipped if the text already ends with it.
   */
  signRelaysWithAgentName?: boolean;
  /**
   * App base URL for the escalation deep-link (ESC-4). e.g. https://app.reeltor.com
   */
  appUrl?: string;
  /**
   * Same-number agents (work JID == personal JID): instead of sending the
   * escalation summary into a dead self-chat, deliver it out-of-band (email).
   * When provided, this is called INSTEAD of transport.sendText to personalJid
   * (ESC-1 / Decision B). The summary is still recorded as escalation_out.
   */
  outOfBandEscalate?: (summary: string) => Promise<void>;
  /**
   * ESC-1 (distinct personal number): when true, the agent has configured a
   * personal WhatsApp number that differs from the business number, so we
   * prefer notifying them on WhatsApp (transport.sendText to agentPersonalJid).
   * WhatsApp's 24h customer-service window means that send can fail with
   * OutsideWindowError (131047); the notifier then falls back to
   * `outOfBandEscalate` (email) if present. When false (same number), the
   * notifier goes straight to the email fallback — a single number can't
   * self-chat. Either way, a notification failure NEVER aborts the escalation.
   */
  escalateViaWhatsApp?: boolean;
  /**
   * Approved WhatsApp template for the personal-number ping when free-form
   * sendText is outside the 24h window. When unset, 131047 falls back to email.
   */
  escalationTemplate?: { name: string; language: string } | null;
  /**
   * BILL-1: message-credit metering. The runner is the sole sender, so it
   * meters here. `balance()` is read inside the per-buyer mutex before an AI
   * answer (0 => escalate). `spend(refId)` debits ONE message credit after a
   * confirmed sendText, idempotent on refId (the outbound messages.id). Omit
   * in unit tests that don't care about billing — the engine then never meters.
   *
   * WA-a (L45): `reserve`/`refund` enable an ATOMIC debit-before-send so two
   * DIFFERENT buyers messaging the same agent (the per-buyer mutex only
   * serializes the SAME buyer) can't both pass a last-credit gate and both get a
   * billed AI reply while only one credit is debited. When `reserve` is present
   * the engine debits ONE credit BEFORE the send, inside the DB advisory lock
   * (W0.2): the loser's reserve returns `false` (no debit) so it escalates to the
   * human instead of leaking a free AI turn. On a send failure after a successful
   * reserve the engine calls `refund(refId)` so a closed socket never leaks a
   * credit. The reservation is keyed on a per-turn ref (`wa-turn:<inbound
   * providerMessageId>`) so a redelivered turn re-reserving the same ref is a
   * no-op (redelivery idempotency, preserving the old post-send `spend` keying on
   * the outbound id). When `reserve` is ABSENT (unit tests / a turn with no
   * provider id) the engine falls back to the legacy `balance()`-pre-gate +
   * post-send `spend()` path, unchanged.
   */
  billing?: {
    /**
     * Authorization-only barrier that runs before transcription/policy LLM
     * work. It must not debit and may use a provisional active-workspace scope
     * for a buyer's very first inbound, before a conversation row exists.
     */
    preflight?: (
      buyerJid: string,
      resolvedListingId?: string | null,
    ) => Promise<void>;
    /**
     * Authoritative durable-scope access check run after outbound jitter and
     * immediately before any provider transport or transcript write.
     */
    authorizeSend?: (buyerJid: string) => Promise<void>;
    balance: (buyerJid: string) => Promise<number>;
    spend: (refId: string, buyerJid: string) => Promise<void>;
    reserve?: (refId: string, buyerJid: string) => Promise<boolean>;
    refund?: (refId: string, buyerJid: string) => Promise<void>;
    /**
     * Settle a durable credit_operations reservation after a confirmed send.
     * Without this, the 15m reclaim sweep can refund a delivered AI turn when
     * the process dies between send and process exit.
     */
    confirm?: (refId: string, buyerJid: string) => Promise<void>;
    /**
     * M5: map a logical ref to a generation-scoped attempt ref so a
     * refund-then-retry path debits again instead of no-opping on the unique
     * ref_id index. When omitted (unit tests), the bare ref is used.
     */
    nextAttemptRef?: (refId: string) => Promise<string>;
  };
  /**
   * AI-2: per-buyer debounce. When set with windowMs > 0, rapid bubbles are
   * coalesced into ONE handleBuyer turn. Omit (or windowMs <= 0) to disable.
   */
  debounce?: { windowMs: number; sleep?: (ms: number) => Promise<void> };
  /**
   * A4: optional locale detector. When provided, the engine runs locale
   * detection on each inbound text and passes the result as
   * `meta.buyerLocale` to `recordInbound`. The recorder's `isNull` guard
   * ensures only the first non-null detection is ever persisted — subsequent
   * calls are no-ops on the DB side. When omitted, `buyerLocale` is null
   * (legacy behaviour — no detection at the engine layer).
   */
  detectLocale?: (text: string) => "es" | "en" | "pt";
  /**
   * FIX 1 (CAN-SPAM): text-first opt-out detection, run on the inbound BEFORE
   * the mode early-return so a STOP/BAJA/"no me contactes" is honored even on
   * an escalated/taken_over/paused thread (where policy.decide — which carries
   * the only other opt-out check — never runs). Injected (NOT imported) so the
   * engine carries no static `@reeltor/conversation` dependency, matching the
   * resolveListing/processInboundMedia convention; pure unit tests omit it (→
   * legacy behaviour: opt-out is only detected inside the 'auto' policy path).
   */
  detectOptOut?: (text: string) => boolean;
  /**
   * M2: per-buyer/day AI-reply cap. Returns true if the buyer is UNDER the cap
   * and the AI may answer; false if the cap is reached (escalate to the human
   * agent — no LLM call, no spend). Gated in the 'auto' path BEFORE
   * policy.decide so a single known buyer can't drain an agent's message
   * credits to zero. On cap it routes into the SAME escalation branch as the
   * 0-balance gate (one-time holding notice, opt-out + self-ID still apply).
   * Optional — absent means no cap. Injected (NOT imported) so the engine
   * carries no ioredis dependency and stays unit-testable; the day-keyed
   * INCR+EXPIRE implementation is wired in the composition layer. MUST fail
   * open (a Redis hiccup must never block a real buyer) — the call site also
   * defends with `.catch(() => true)`.
   */
  checkBuyerDailyCap?: (buyerJid: string) => Promise<boolean>;
  /**
   * WA-c (L48): cheap dedup probe run BEFORE any paid media download/transcription.
   * Returns true when an inbound with this `providerMessageId` was already
   * recorded for this buyer (a Kapso retry / pub-sub-plus-backlog double
   * delivery), so the engine short-circuits the turn WITHOUT re-downloading the
   * blob to R2 or re-transcribing the audio via the paid LLM. The full
   * `recordInbound` idempotency gate still runs afterwards as the authoritative
   * dedup (this probe only saves the upstream COGS in the common redelivery
   * case). Injected — NOT imported — so the engine carries no `@reeltor/db`
   * dependency; pure unit tests omit it (→ legacy behaviour: media is processed
   * before the recordInbound gate). Returns false on any miss / no provider id.
   */
  isDuplicateInbound?: (
    buyerJid: string,
    providerMessageId: string,
  ) => Promise<boolean>;
  /** Download+persist ordinary inbound media and transcribe audio when the engine
   *  asks for it (ctx.transcribe). The engine sets transcribe=true on the AI path
   *  (mode 'auto', under the daily cap) AND for voice opt-out detection on a
   *  non-terminal thread (even over cap), and false otherwise — so an over-cap,
   *  non-opt-out audio turn never pays for transcription. `ctx.mode` is still
   *  passed for context/logging. Compliance-only transcription validates the
   *  same bounded download but may intentionally return no persisted object.
   *  Returns the persisted media row (for
   *  messages.media) and the transcript (for the AI + aiMeta). Injected so the
   *  engine carries no R2/LLM dependency; omitted in pure unit tests. */
  processInboundMedia?: (
    media: {
      kind: string;
      url: string | null;
      mimeType: string | null;
      sizeBytes: number | null;
    },
    ctx: {
      userId: string;
      mode: string;
      transcribe: boolean;
      /**
       * Ask for a one-paragraph description of a buyer-sent image or document.
       * True only on the AI answer path (mode 'auto', under cap, entitled), so a
       * thread a human is already handling never spends vision budget. The
       * implementation reserves from the per-workspace monthly pool and returns
       * null when it is exhausted.
       */
      describe: boolean;
      /** Transcript is usable only for mandatory opt-out detection. */
      complianceOnly: boolean;
    },
  ) => Promise<{
    transcript: string | null;
    description: string | null;
    persisted: PersistedMedia | null;
  }>;
  /** C3: resolve up to `count` public photo URLs for the buyer's anchored listing
   *  (cover first). Returns [] when there's no anchored listing or no public
   *  photos. Injected so the engine carries no @reeltor/db / @reeltor/pipeline
   *  dependency — the DB/R2-coupled impl is wired in `buildAgentEngine`. */
  resolveListingPhotos?: (
    buyerJid: string,
    count: number,
  ) => Promise<Array<{ url: string; aiEnhanced: boolean }>>;
  /**
   * Hard ceiling on buyer-facing MEDIA bubbles (sendImage calls) in one turn.
   * Defaults to DEFAULT_MAX_BUYER_MEDIA_PER_TURN. Values below 1 are treated as
   * 1 · a photo turn that sends nothing would be worse than one that sends one.
   */
  maxBuyerMediaPerTurn?: number;
  /**
   * Optional: turn an AI answer into a native WhatsApp voice note. Returns the
   * playable URL, or null when the workspace has voice replies off, the daily
   * cap is spent, the key is missing, or synthesis failed. Injected so the
   * engine carries no ElevenLabs/R2 dependency; when omitted the engine always
   * sends text, which is today's behaviour.
   *
   * The voice note REPLACES the text bubble, so a turn still emits exactly one
   * buyer-facing provider send.
   */
  synthesizeVoiceReply?: (input: {
    buyerJid: string;
    text: string;
    buyerLocale: "es" | "en" | "pt" | undefined;
  }) => Promise<{ url: string } | null>;
  /**
   * Append a private CRM note to the lead behind a buyer thread. Returns false
   * when there is no lead row yet. Injected so the engine carries no
   * `@reeltor/db` dependency; omitted in unit tests (dictated notes then
   * confirm nothing and fall through silently).
   */
  appendAgentNote?: (buyerJid: string, note: string) => Promise<boolean>;
  /**
   * Resolve up to `max` shortlist cards for the buyer's agent (cover photo,
   * one line of detail, a CTA to the public listing page). Returns fewer than
   * two, or [], when a carousel is off for the workspace or the inventory has no
   * usable cover photos. Injected so the engine carries no @reeltor/db
   * dependency; omitted in unit tests.
   */
  resolveShortlistCards?: (
    buyerJid: string,
    max: number,
    locale: "es" | "en" | "pt" | undefined,
  ) => Promise<CarouselCard[]>;
  /** Demo-only: resolve the listing's pre-rendered AI video for the buyer's
   *  locale (cover language first, else any ready video). Returns null when
   *  there's no anchored listing or no resolvable video → the send_video branch
   *  falls back to the caption as text. Only the demo policy emits send_video. */
  resolveListingVideo?: (
    buyerJid: string,
    locale: "es" | "en" | "pt" | undefined,
  ) => Promise<{ url: string } | null>;
  /**
   * Portfolio cover photos: one cover image per picked listing id, already
   * capped at 3 by the caller. Returns [] when none resolve — the engine still
   * sends the card text (photos are garnish, not the answer).
   */
  resolvePortfolioPhotos?: (
    listingIds: string[],
  ) => Promise<Array<{ url: string; caption: string }>>;
  /**
   * A2: enqueue an off-hours escalation summary to fire at `deferUntil` (epoch
   * ms). When wired and the decision is offHoursDeferred, the engine enqueues
   * instead of pinging the agent now. Omit → always ping immediately (today's
   * behaviour, preserved for unconfigured agents and unit tests).
   */
  enqueueDeferredEscalation?: (
    job: { userId: string; summary: string },
    deferUntil: number,
  ) => Promise<void>;
  /**
   * CRM-04: flip the agent's lead-rotation availability from the personal
   * WhatsApp command channel (`/away`, `/back`, and natural-language twins).
   * Returns `'ok'` when the flag was written, `'not_in_team'` for personal
   * workspaces (so the engine can reply with a localized explanation). Omit
   * in pure unit tests (availability intents become no-ops).
   */
  setLeadAvailability?: (
    acceptingLeads: boolean,
  ) => Promise<'ok' | 'not_in_team'>;
}

export class Engine {
  // AI-3 / TK-4: serialize handling per buyer so concurrent inbound messages
  // (Baileys dispatches each upsert fire-and-forget) don't race the mode read.
  private readonly buyerMutex = createKeyedMutex();
  // AI-2: optional quiet-window debouncer; null when disabled.
  private readonly debouncer: BuyerDebouncer | null;
  /**
   * The live transport the engine listens on (inbound) and sends over
   * (outbound). Mutable so a reconnect can repoint it without rebuilding the
   * engine — see `rebind`. Initialised from opts.transport; every send and the
   * inbound listener read THIS field (not opts.transport) so a rebind takes
   * effect everywhere at once.
   */
  private transport: WhatsappTransport;
  /**
   * WA-e (L46): escalation routing mode, mutable so a reconnect that changes the
   * agent's identity (a business re-pair or a personal-number add/remove) can
   * flip WhatsApp-vs-out-of-band escalation without rebuilding the engine — see
   * `rebindIdentity`. Initialised from opts.escalateViaWhatsApp; the escalation
   * path reads THIS field (not opts) so a refresh takes effect everywhere.
   * `routerContext` is refreshed in place (its fields are read live by
   * classifyEvent + the escalation send) so it needs no separate shadow field.
   */
  private escalateViaWhatsApp: boolean;
  /**
   * Dedup for the 0-credit agent ping. Without this, every inbound after the
   * balance hits 0 would text the agent "you're out of credits" (in addition
   * to the per-buyer escalation summary). One ping per 6h is enough to make
   * the cause of "AI stopped answering" obvious without spam.
   */
  private lastOutOfCreditsNotifyAt = 0;
  private static readonly OUT_OF_CREDITS_NOTIFY_TTL_MS = 6 * 60 * 60 * 1000;

  constructor(private readonly opts: EngineOptions) {
    this.transport = opts.transport;
    this.escalateViaWhatsApp = opts.escalateViaWhatsApp ?? false;
    this.debouncer =
      opts.debounce && opts.debounce.windowMs > 0
        ? createBuyerDebouncer({
            ...opts.debounce,
            // WA-d (M7): route a failed coalesced turn to the engine's error sink
            // so a DB/LLM blip on the hot inbound path is surfaced instead of
            // becoming an unhandledRejection that crashes the runner when no
            // Sentry DSN registered a process handler.
            onError: (err) => this.opts.onSideEffectError?.(err),
          })
        : null;
  }

  attach(): void {
    this.listen(this.transport);
  }

  /**
   * Reconnect support. The wa-runner builds a BRAND-NEW transport on every
   * (re)connect (a Kapso disconnect→connect cycle, a deploy, a socket drop),
   * but the engine was bound to the PREVIOUS one. Repoint it at the new
   * transport and start listening on it.
   *
   * Without this the post-reconnect window black-holed inbound: the new
   * transport replaces the old one in the Redis inbound-subscriber map, so live
   * messages route to it — but its onMessage handler list is empty (the engine
   * still listened on the old, now-detached transport), so they buffered in
   * `pendingInbound` and were never processed until a full process restart.
   * Outbound was equally stale: every send targeted the old transport. Rebinding
   * fixes both at once. Idempotent — a redundant rebind to the already-bound
   * transport is a no-op so the inbound handler is never registered twice.
   */
  rebind(transport: WhatsappTransport): void {
    if (transport === this.transport) return;
    this.transport = transport;
    this.listen(transport);
  }

  /**
   * WA-e (L46): refresh the agent's IDENTITY on reconnect. `rebind` only
   * repoints the transport; the routerContext (own JID / personal JID) and the
   * escalation mode were frozen at the first `buildAgentEngine`. But startSession
   * re-reads the session on every connect, so the agent can reconnect with a
   * DIFFERENT business number (a re-pair) or a changed/removed personal WhatsApp
   * number. Without this refresh, classifyEvent compares inbound against the
   * STALE own JID — the agent's own messages from the new number are classified
   * as a buyer (the AI converses with itself) — and escalations route to the
   * stale personal JID / wrong same-number mode.
   *
   * routerContext fields are mutated IN PLACE because classifyEvent and the
   * escalation send read `this.opts.routerContext` live. `escalateViaWhatsApp`
   * is updated on the mutable instance field the escalation path reads. Each
   * field is optional so a caller can update only what changed; `agentUserId` is
   * intentionally NOT updatable (the same agent owns the engine for its life).
   */
  rebindIdentity(identity: {
    agentWorkOwnJid?: string;
    agentPersonalJid?: string;
    escalateViaWhatsApp?: boolean;
  }): void {
    if (identity.agentWorkOwnJid !== undefined) {
      this.opts.routerContext.agentWorkOwnJid = identity.agentWorkOwnJid;
    }
    if (identity.agentPersonalJid !== undefined) {
      this.opts.routerContext.agentPersonalJid = identity.agentPersonalJid;
    }
    if (identity.escalateViaWhatsApp !== undefined) {
      this.escalateViaWhatsApp = identity.escalateViaWhatsApp;
    }
  }

  private listen(transport: WhatsappTransport): void {
    transport.onMessage(async (event) => {
      // WA-d (M7): the inbound handler is the hot path that the transport
      // dispatches fire-and-forget. ANY throw escaping here (the non-debounced
      // runCoalesced, the command path, or even classifyEvent) would surface as
      // an unhandledRejection — and with no Sentry DSN registering a process
      // handler, modern Node terminates the whole runner, taking down WhatsApp
      // for every managed agent. Route every failure to the engine's error sink
      // instead. (The DEBOUNCED path has its own try/catch inside the debouncer's
      // detached IIFE, also wired to onSideEffectError.)
      try {
        const classified = classifyEvent(event, this.opts.routerContext);
        if (classified.kind === "ignore") return;
        if (classified.kind === "buyer_message") {
          const runCoalesced = (coalesced: {
            text: string;
            providerMessageId: string | null;
            nonTextKind: string | null;
            media: InboundMedia | null;
            providerTranscript: string | null;
            adReferral: typeof classified.adReferral;
          }): Promise<void> =>
            this.buyerMutex.run(classified.buyerJid, () =>
              this.handleBuyer({
                buyerJid: classified.buyerJid,
                buyerName: classified.buyerName,
                text: coalesced.text,
                providerMessageId: coalesced.providerMessageId,
                nonTextKind: coalesced.nonTextKind,
                media: coalesced.media,
                providerTranscript: coalesced.providerTranscript,
                adReferral: coalesced.adReferral,
                businessScopedUserId: classified.businessScopedUserId,
                parentBusinessScopedUserId: classified.parentBusinessScopedUserId,
                username: classified.username,
              }),
            );
          if (this.debouncer) {
            this.debouncer.push(
              classified.buyerJid,
              {
                text: classified.text,
                providerMessageId: classified.providerMessageId,
                nonTextKind: classified.nonTextKind,
                media: classified.media,
                providerTranscript: classified.providerTranscript,
                adReferral: classified.adReferral,
              },
              runCoalesced,
            );
          } else {
            await runCoalesced({
              text: classified.text,
              providerMessageId: classified.providerMessageId,
              nonTextKind: classified.nonTextKind,
              media: classified.media,
              providerTranscript: classified.providerTranscript,
              adReferral: classified.adReferral,
            });
          }
          return;
        }
        await this.handleClassifiedCommand(classified);
      } catch (err) {
        this.opts.onSideEffectError?.(err);
      }
    });
  }

  private async handleBuyer(input: {
    buyerJid: string;
    buyerName: string | null;
    text: string;
    providerMessageId?: string | null;
    nonTextKind?: string | null;
    media?: InboundMedia | null;
    providerTranscript?: string | null;
    adReferral?: import('./transport/index').IncomingMessage['adReferral'];
    businessScopedUserId?: string | null;
    parentBusinessScopedUserId?: string | null;
    username?: string | null;
  }): Promise<void> {
    const mode = await this.opts.storage.getMode(input.buyerJid);
    // WA-c (L48): a CHEAP dedup probe BEFORE any paid media download/transcription.
    // The authoritative idempotency gate is still `recordInbound` below (its
    // partial-unique (conversation, wa_message_id) index is the source of truth),
    // but that gate ran AFTER processInboundMedia — so a redelivered media
    // message (Kapso retry / pub-sub-plus-backlog double delivery) re-downloaded
    // the blob to R2 and re-transcribed the audio via the paid LLM every time,
    // only to be dropped afterward. Probe first: when this provider id was
    // already recorded for this buyer, short-circuit the turn here, before any
    // upstream COGS. The per-buyer mutex serializes same-buyer messages, so a
    // redelivery arrives after its original committed and the probe sees it.
    if (input.providerMessageId && this.opts.isDuplicateInbound) {
      const dup = await this.opts.isDuplicateInbound(
        input.buyerJid,
        input.providerMessageId,
      );
      if (dup) return;
    }
    // Persist the inbound regardless of mode — even when the agent has
    // taken over, the transcript should stay complete for the inbox UI.
    // AI-1: recordInbound is idempotent; `false` means this WhatsApp message
    // was already stored (a reconnect/retry redelivery), so we stop here and do
    // not reply / extract / escalate again.
    // KB-1: resolve the listing anchor from the [#slug] prefill token BEFORE
    // recording, so the DB lookup is not held inside the mutex's write path
    // longer than needed. A miss (no token, wrong agent, inactive listing)
    // resolves to null — the conversation stays unanchored and the lookup's
    // disambiguate-or-escalate rule (never pick oldest) handles >1 listing.
    // The resolver is injected (not imported) so the engine carries no static
    // `@reeltor/db` dependency; pure unit tests omit it.
    const resolvedListingId =
      (await this.opts.resolveListing?.({
        agentUserId: this.opts.routerContext.agentUserId,
        buyerJid: input.buyerJid,
        text: input.text,
      })) ?? null;

    // M2 / WA-MEDIA-OPTOUT-CAP: read the per-buyer daily AI-reply cap NOW —
    // BEFORE the paid media transcription below — so an over-cap buyer can't
    // drain credits by spamming voice notes (each one previously transcribed via
    // the paid LLM before the cap, downstream, flipped the turn to escalate). The
    // cap is a cheap Redis INCR; the transcription is the expensive spend, so the
    // cheap check goes first. Only the AI path ('auto' mode) is capped — the
    // non-auto modes early-return below without an LLM reply, so we must NOT
    // consume cap budget (the INCR has a side effect) on those turns; their only
    // spend is the opt-out transcription, which is mandatory and uncapped. Fail
    // OPEN: a hook error (e.g. Redis down) resolves to "under cap" so a real
    // buyer is never blocked by an infra blip (the .catch here is the single
    // source of that guarantee).
    const underCap =
      mode === "auto" && this.opts.checkBuyerDailyCap
        ? await this.opts.checkBuyerDailyCap(input.buyerJid).catch(() => true)
        : true;

    // Authorization-aware paid-work preflight. This deliberately runs before
    // media transcription and policy.decide(), not merely before the eventual
    // debit: a removed member or a Team whose owner lapsed must not burn any
    // provider COGS and then discover at reserve time that the pool is closed.
    let paidWorkAuthorized = true;
    if (mode === "auto" && underCap && this.opts.billing?.preflight) {
      try {
        await this.opts.billing.preflight(input.buyerJid, resolvedListingId);
      } catch (err) {
        this.opts.onSideEffectError?.(err);
        paidWorkAuthorized = false;
      }
    }

    // B5 / WA-MEDIA-OPTOUT-CAP: process inbound media BEFORE recording. The
    // injected hook always downloads+persists the blob (so the inbox can render
    // it in every mode); whether it TRANSCRIBES audio is now decided HERE and
    // passed via `ctx.transcribe`, so the engine controls the paid spend:
    //   - AI answer path: transcribe when the thread is AI-handled ('auto') AND
    //     under the daily cap (the transcript becomes the `effectiveText` the AI
    //     answers; an opt-out spoken on an auto thread is caught by the same
    //     transcript via the detectOptOut check below).
    //   - Voice opt-out on a non-terminal thread, whether the human is handling it
    //     (escalated/paused/taken_over) OR the buyer is over the daily cap on the
    //     AI path (mode 'auto', !underCap): transcribe audio whenever an opt-out
    //     detector is wired and the thread isn't already terminal — so the opt-out
    //     check below sees the transcript and a buyer who opts out BY VOICE is
    //     honored. CAN-SPAM precedence is "opt-out first, then cap, then spend":
    //     the cap escalation never advances durable mode, so an over-cap buyer who
    //     then says "dar de baja" would otherwise be silently escalated (no ack, no
    //     opted_out) — the exact gap D4 closes, shifted to the over-cap auto case.
    //     These modes carry no extra AI spend (the cap already blocks the LLM turn;
    //     escalated/paused/taken_over never call the LLM), so this never amplifies
    //     cost per the cap; the 16MB cap + 20s timeout in media-store bounds each
    //     read. Honoring an opt-out is mandatory (CAN-SPAM).
    // An OVER-CAP auto audio turn with NO opt-out detector wired still skips
    // transcription entirely: it can't be answered (cap reached) and it escalates
    // to the human, so we never pay for a transcript we won't act on. The original
    // synthetic text (e.g. '[audio message]') stays the recorded `bodyText`. The
    // hook is injected so the engine carries no R2/LLM dependency; pure unit tests
    // omit it (→ legacy escalate-on-media behaviour). Fail-safe: a throwing hook
    // is routed to onSideEffectError and the flow falls through to escalation.
    const isAudio = input.media?.kind === "audio";
    const isVisual =
      input.media?.kind === "image" || input.media?.kind === "document";
    // The provider may have transcribed the voice note already and shipped the
    // text on the same webhook. That transcript is free; ours is a paid
    // OpenRouter call on the same bytes. Prefer the free one, always.
    const providerTranscript = input.providerTranscript?.trim() || null;
    const wantTranscript =
      !providerTranscript &&
      ((mode === "auto" && underCap && paidWorkAuthorized) ||
        (isAudio &&
          !!this.opts.detectOptOut &&
          mode !== "opted_out" &&
          (mode !== "auto" || !underCap || !paidWorkAuthorized)));
    // Vision is paid, so ask for it ONLY when the AI is actually going to answer
    // this turn. An escalated / paused / over-cap / unentitled turn goes to the
    // human, who can open the attachment in the inbox for free.
    const wantDescription =
      isVisual && mode === "auto" && underCap && paidWorkAuthorized;
    let effectiveText = providerTranscript ?? input.text;
    let persistedMedia: PersistedMedia | null = null;
    let transcript: string | null = providerTranscript;
    let transcriptSource: "provider" | "openrouter" | null = providerTranscript
      ? "provider"
      : null;
    let mediaDescription: string | null = null;
    // Once entitlement is denied, ordinary media processing also stops. Audio
    // is the sole exception: a bounded transcription is required to recognize
    // a spoken STOP/BAJA and honor the compliance request. Its transcript is
    // never allowed to reach policy/AI work (the denied branch returns below).
    const shouldProcessMedia =
      paidWorkAuthorized ||
      (isAudio && !!this.opts.detectOptOut && mode !== "opted_out");
    if (input.media && this.opts.processInboundMedia && shouldProcessMedia) {
      try {
        const out = await this.opts.processInboundMedia(input.media, {
          userId: this.opts.routerContext.agentUserId,
          mode,
          transcribe: wantTranscript,
          describe: wantDescription,
          complianceOnly: !paidWorkAuthorized,
        });
        // The blob is still downloaded and stored in every mode so the inbox can
        // play it back; only the PAID transcription is skipped above.
        persistedMedia = out.persisted;
        if (out.transcript) {
          transcript = out.transcript;
          transcriptSource = "openrouter";
          effectiveText = out.transcript;
        }
        // A described image becomes the buyer's turn content, so the existing
        // "non-text we could not turn into text" gate below stops firing and the
        // AI answers the screenshot. A null description (budget exhausted,
        // provider down, unsupported mime) leaves effectiveText === input.text
        // and the turn escalates exactly as it does today.
        if (out.description) {
          effectiveText = out.description;
          mediaDescription = out.description;
        }
      } catch (err) {
        this.opts.onSideEffectError?.(err); // fail-safe: fall through to escalation
      }
    }
    // A provider transcript arrives independently of the download, so fold it
    // onto the persisted row rather than relying on the hook to have it.
    if (persistedMedia && transcript) {
      persistedMedia = { ...persistedMedia, transcript };
    }

    const complianceOptOut =
      mode !== "opted_out" && !!this.opts.detectOptOut?.(effectiveText);

    // A queued inbound can arrive after Personal cancellation or Team-owner
    // lapse. Preserve the mandatory opt-out exception above, but otherwise
    // drop it before transcript writes, policy work, ordinary provider sends,
    // or escalation notifications.
    if (!paidWorkAuthorized && !complianceOptOut) return;

    const stored = await this.opts.messages?.recordInbound(
      input.buyerJid,
      input.text,
      input.providerMessageId,
      {
        resolvedListingId,
        // IS-7: persist the Baileys pushName first-time-only.
        buyerName: input.buyerName,
        // A4: detect the buyer's locale on each inbound and let the recorder's
        // isNull guard persist it on first write only. When no detector is
        // injected, null preserves the pre-A4 behaviour.
        buyerLocale: this.opts.detectLocale?.(input.text) ?? null,
        // B5: persist the downloaded media row + the transcript (when any) so
        // the inbox renders the blob and the AI history loader sees the text.
        media: persistedMedia
          ? (persistedMedia as unknown as Record<string, unknown>)
          : null,
        aiMeta: transcript
          ? { transcript, transcriptSource }
          : mediaDescription
            ? { mediaDescription }
            : null,
        adReferral: input.adReferral ?? null,
        businessScopedUserId: input.businessScopedUserId ?? null,
        parentBusinessScopedUserId: input.parentBusinessScopedUserId ?? null,
        username: input.username ?? null,
      },
    );
    if (stored === false) return;
    // FIX 1 (CAN-SPAM) / WA-MEDIA-OPTOUT-CAP: honor an opt-out BEFORE the mode
    // early-return. The only other opt-out check lives inside policy.decide()
    // (reached solely from the 'auto' branch below), so without this a STOP/BAJA/
    // "no me contactes" sent while a thread is escalated/taken_over/paused was
    // silently dropped — no ack, no durable opted_out. Run on `effectiveText`,
    // NOT the raw inbound: for a VOICE note `input.text` is the synthetic
    // placeholder ('[audio message]') while `effectiveText` is the transcript
    // (transcribed above on the AI path, and — crucially — also on a non-auto
    // thread when an opt-out detector is wired), so a buyer who opts out by voice
    // on an escalated/paused/taken_over thread is honored too. An already
    // opted_out thread is terminal and skips even this (no double-ack). The state machine maps escalated/taken_over/paused/auto →
    // BUYER_OPTED_OUT → opted_out, so advanceMode does the right transition from
    // any of them.
    if (complianceOptOut) {
      // Ack in the buyer's detected language (the inbound may be a terse token
      // like "STOP" that the generic detector can't localize; the injected
      // detectLocale hook still gives a best-effort locale, falling back to the
      // agent's market locale). We deliberately do NOT escalate — the buyer
      // wants silence, pinging the agent would be noise.
      const ackChatLocale = this.opts.detectLocale?.(effectiveText);
      const ackLocale = ackChatLocale
        ? chatToCatalogLocale(ackChatLocale)
        : this.opts.agentLocale;
      const ackText = getMessages(ackLocale).ai.optOutAck;
      await this.completeOptOut(input.buyerJid, mode, ackText, {
        source: "ai_assist",
        optOut: true,
      });
      return;
    }
    // A2: 'escalated' in this early-return is ALSO what guarantees the buyer
    // gets exactly one holding ack per escalation window — follow-ups on an
    // already-escalated thread never reach the escalation block below.
    // Removing it would re-send the holding line on every message (spam).
    // A2: 'reply_pending_approval' is also early-returned — a buyer message
    // arriving while a draft is parked awaiting agent approval must NOT trigger
    // a new AI turn (the agent hasn't approved or overridden the existing draft).
    if (
      mode === "paused" ||
      mode === "taken_over" ||
      mode === "opted_out" ||
      mode === "escalated" ||
      mode === "reply_pending_approval"
    )
      return;

    // M2: per-buyer daily AI-reply cap was already read ABOVE (before the paid
    // transcription) and is narrowed to the 'auto' path here (the non-auto modes
    // early-returned above). It gates BEFORE policy.decide so an over-cap buyer
    // never triggers an LLM call (and therefore never spends a message credit).
    // On cap we route into the SAME escalation branch the 0-balance gate uses:
    // set decision={kind:'escalate'} and skip the policy call entirely, so
    // self-ID + once-per-window holding-notice all still apply.

    // AI-11 / B5: a non-text bubble we could NOT turn into text (an image, or a
    // failed/skipped transcription) still escalates — the AI can't answer media,
    // and silently dropping it loses the lead. But when audio was transcribed
    // (effectiveText !== input.text), we answer it like ordinary text.
    // AI-4: never let an LLM/transport failure (429 / timeout / 5xx) drop the
    // buyer's message. A failed decision fails SAFE — escalate to the human so
    // the lead is preserved — and the error is surfaced for observability.
    let decision: PolicyDecision;
    if (!underCap || !paidWorkAuthorized) {
      // M2 cap reached: hand off to the human without paying for an LLM turn,
      // mirroring the 0-balance gate's `decision = { kind: 'escalate' }` and
      // its fall-through to the escalation path below.
      decision = { kind: "escalate" };
    } else if (input.nonTextKind && effectiveText === input.text) {
      decision = { kind: "escalate" };
    } else {
      try {
        decision = await this.opts.policy.decide({
          buyerJid: input.buyerJid,
          text: effectiveText,
        });
      } catch (err) {
        this.opts.onSideEffectError?.(err);
        decision = { kind: "escalate" };
      }
    }

    if (decision.kind === "answer" || decision.kind === "disambiguate") {
      // BILL-1 pre-gate: the AI conversational answer — and the D2 "which
      // property?" disambiguation question — are billable work. Read the message
      // balance INSIDE the per-buyer mutex so two concurrent inbounds can't both
      // pass a 1-credit gate. 0 credits => escalate to the agent instead of
      // auto-replying (promotes the old <=20% warning to a hard 0-gate). Falls
      // through to the escalation branch below.
      if (this.opts.billing) {
        const balance = await this.opts.billing.balance(input.buyerJid);
        if (balance <= 0) {
          await this.notifyAgentNoCreditsThrottled();
          decision = { kind: "escalate" };
        }
      }
    }

    // C3: a photo batch is metered exactly like an AI answer (one credit). Two
    // hard fall-throughs to escalation happen BEFORE any read-receipt / typing
    // side effect so we never send wrong/empty media:
    //   1. 0 credits => escalate (same hard 0-gate as the answer branch).
    //   2. no resolvable public photos for the anchored listing => escalate so
    //      the human can handle it (never send an empty batch).
    // The resolved urls and aiEnhanced flags are captured here so the send branch below doesn't
    // re-resolve them.
    let photos: Array<{ url: string; aiEnhanced: boolean }> = [];
    if (decision.kind === "send_photos") {
      if (this.opts.billing) {
        const balance = await this.opts.billing.balance(input.buyerJid);
        if (balance <= 0) {
          await this.notifyAgentNoCreditsThrottled();
          decision = { kind: "escalate" };
        }
      }
    }
    if (decision.kind === "send_portfolio") {
      // Same money choreography as send_photos: hard 0-balance pre-gate, then
      // ONE credit for the whole reply (card text + up to 3 cover photos).
      // UNLIKE send_photos, an empty photo set does NOT escalate: the card text
      // is the answer, and the photos are the garnish. Dropping a correct
      // inventory answer because a listing has no cover image would recreate the
      // exact "24/7 receptionist" failure this feature exists to fix.
      if (this.opts.billing) {
        const balance = await this.opts.billing.balance(input.buyerJid);
        if (balance <= 0) {
          await this.notifyAgentNoCreditsThrottled();
          decision = { kind: "escalate" };
        }
      }
    }
    if (decision.kind === "send_photos") {
      const mediaCap = Math.max(
        1,
        this.opts.maxBuyerMediaPerTurn ?? DEFAULT_MAX_BUYER_MEDIA_PER_TURN,
      );
      const resolved =
        (await this.opts.resolveListingPhotos?.(
          input.buyerJid,
          Math.min(decision.count, mediaCap),
        )) ?? [];
      // Belt AND braces: the demo resolver ignores `count`.
      photos = resolved.slice(0, mediaCap);
      if (photos.length === 0) {
        decision = { kind: "escalate" };
      }
    }

    // WA-a (L45): atomic debit BEFORE the send. The cheap `balance() <= 0`
    // pre-gates above only avoid wasted work when the agent is *clearly* empty;
    // they do NOT close the cross-buyer race, because two DIFFERENT buyers run
    // handleBuyer concurrently (the per-buyer mutex keys on buyerJid) and both
    // can read balance=1 and pass. Reserve ONE credit here — inside the DB
    // advisory lock (W0.2) — so exactly one of the racers debits; the loser's
    // reserve returns false and falls through to the SAME escalation branch the
    // 0-balance gate uses (one-time holding notice, opt-out + self-ID still
    // apply). Keyed on the inbound providerMessageId so a redelivered turn
    // re-reserving the same ref is a no-op (redelivery idempotency). When
    // `reserve` is absent (unit tests / no provider id) we leave `reservedRef`
    // null and `sendMeteredReply` keeps the legacy post-send `spend()` path.
    let reservedRef: string | null = null;
    // PIPE-09: do NOT reserve/spend on `draft` (suggest mode). Draft delivery
    // is agent-facing only; metering happens when the agent approves and the
    // buyer-facing send runs (see reply_pending_approval approval path).
    if (
      this.opts.billing?.reserve &&
      input.providerMessageId &&
      (decision.kind === "answer" ||
        decision.kind === "disambiguate" ||
        decision.kind === "send_photos" ||
        decision.kind === "send_portfolio" ||
        decision.kind === "send_video")
    ) {
      const baseRef = `wa-turn:${input.providerMessageId}`;
      const ref = this.opts.billing.nextAttemptRef
        ? await this.opts.billing.nextAttemptRef(baseRef)
        : baseRef;
      let reserved = false;
      try {
        reserved = await this.opts.billing.reserve(ref, input.buyerJid);
      } catch (err) {
        // A reserve failure (DB blip) fails SAFE: escalate rather than send an
        // un-metered reply. The error is surfaced for observability.
        this.opts.onSideEffectError?.(err);
        reserved = false;
      }
      if (reserved) {
        reservedRef = ref;
      } else {
        // Reserve returns false on insufficient credits (or redelivery no-op
        // races). Surface the out-of-credits cause once so the agent doesn't
        // only see a flood of unexplained escalations.
        await this.notifyAgentNoCreditsThrottled();
        decision = { kind: "escalate" };
      }
    }

    if (decision.kind === "answer") {
      // BILL-1: meter on a CONFIRMED send only. The billing pre-gate above
      // already escalated on 0 credits, so reaching here means we send + spend.
      // Capture text in a const so the closure doesn't refer to the mutable
      // `decision` let variable (TypeScript can't narrow let variables in closures).
      const answerText = decision.text;
      // Voice, when the workspace opted in. Never on the FIRST AI outbound: that
      // one carries the D4 self-identification and opt-out disclosure, which has
      // to be readable, not spoken. Any failure falls through to text.
      let voiceUrl: string | null = null;
      if (this.opts.synthesizeVoiceReply && this.transport.sendAudio) {
        try {
          const hasPrior =
            (await this.opts.messages?.hasPriorAiOutbound(input.buyerJid)) ??
            false;
          if (hasPrior) {
            const voice = await this.opts.synthesizeVoiceReply({
              buyerJid: input.buyerJid,
              text: answerText,
              buyerLocale: decision.buyerLocale,
            });
            voiceUrl = voice?.url ?? null;
          }
        } catch (err) {
          this.opts.onSideEffectError?.(err);
        }
      }
      await this.sendMeteredReply({
        buyerJid: input.buyerJid,
        sourceText: input.text,
        providerMessageId: input.providerMessageId,
        // Record the WORDS either way, so the inbox, the lead timeline and the
        // AI's own history all read the answer as text.
        recordBody: answerText,
        send: voiceUrl
          ? () => this.transport.sendAudio!(input.buyerJid, voiceUrl!)
          : () => this.transport.sendText(input.buyerJid, answerText),
        aiMeta: voiceUrl
          ? { ...(decision.aiMeta ?? {}), voice: true }
          : decision.aiMeta,
        reservedRef,
      });
      return;
    }

    // A2: autonomyLevel=suggest — the AI drafted a buyer reply. Send the draft
    // to the AGENT (not the buyer) with a reply token and approval hint, park the
    // thread in reply_pending_approval. PIPE-09: no message credit until the
    // agent approves and the buyer-facing send completes.
    if (decision.kind === "draft") {
      const token = generateReplyToken();
      const hint = APPROVAL_HINT[this.opts.agentLocale];
      const draftText = decision.text;
      const agentMsg = `[#${token}] ${draftText}\n\n${hint}`;
      const send = async () => {
        await this.transport.sendText(
          this.opts.routerContext.agentPersonalJid,
          agentMsg,
        );
      };
      try {
        await send();
      } catch (err) {
        this.opts.onSideEffectError?.(err);
        decision = { kind: "escalate" };
      }
      // Re-narrow: if decision is still 'draft' (send succeeded), park the thread.
      if (decision.kind === "draft") {
        await this.opts.storage.setPendingDraft(input.buyerJid, draftText);
        await this.opts.storage.setReplyToken(input.buyerJid, token);
        // Record as agent-facing (escalation_out) — not in the buyer-facing history.
        await this.opts.messages?.recordOutbound(
          input.buyerJid,
          agentMsg,
          "escalation_out",
        );
        // Enable the "single pending thread" fallback for command routing (WS-4)
        // so the agent can reply 'OK' without quoting or including the token.
        await this.opts.storage.setLastEscalated(input.buyerJid);
        await this.advanceMode(input.buyerJid, mode, "AI_DRAFTED");
        return;
      }
      // else: fell through to escalate — the escalation block below handles it.
    }

    if (decision.kind === "disambiguate") {
      // D2: the agent has >1 active listing and this thread isn't anchored yet,
      // so we ask WHICH property (a numbered list) instead of escalating. Metered
      // exactly like an AI answer — one message credit — via the same confirmed-
      // send choreography. The 0-balance pre-gate above already escalated when
      // there are no credits, so reaching here means we send + charge.
      // D4: when this clarifying question is the FIRST AI outbound (an unanchored
      // multi-listing buyer's first message), prefix the self-ID + opt-out
      // disclosure so even a disambiguation reply identifies as the AI. Never
      // throw — the disclosure check must not block the message.
      let disambigText = decision.text;
      try {
        const hasPrior =
          (await this.opts.messages?.hasPriorAiOutbound(input.buyerJid)) ??
          true;
        if (!hasPrior) {
          const prefixLocale = decision.buyerLocale
            ? chatToCatalogLocale(decision.buyerLocale)
            : this.opts.agentLocale;
          disambigText = `${formatFirstContactPrefix(
            this.opts.agentName ?? "",
            prefixLocale,
            this.opts.aiName ?? null,
          )}\n\n${disambigText}`;
        }
      } catch {
        // disclosure check must never block the disambiguation question
      }
      // One carousel bubble beats one text list. A carousel is a SINGLE provider
      // send carrying up to ten cards, so it costs one Meta service message and
      // never touches the per-turn media budget. Any failure falls back to the
      // text question, which is always correct.
      let cards: CarouselCard[] = [];
      if (this.opts.resolveShortlistCards && this.transport.sendCarousel) {
        try {
          cards = await this.opts.resolveShortlistCards(
            input.buyerJid,
            CAROUSEL_MAX_CARDS,
            decision.buyerLocale,
          );
        } catch (err) {
          this.opts.onSideEffectError?.(err);
          cards = [];
        }
      }
      const useCarousel = cards.length >= CAROUSEL_MIN_CARDS;
      await this.sendMeteredReply({
        buyerJid: input.buyerJid,
        sourceText: input.text,
        providerMessageId: input.providerMessageId,
        recordBody: disambigText,
        send: useCarousel
          ? async () => {
              try {
                await this.transport.sendCarousel!(
                  input.buyerJid,
                  disambigText,
                  cards,
                );
              } catch (err) {
                // A rejected carousel (WABA without the format, malformed card,
                // provider 4xx) must never cost the buyer the question.
                this.opts.onSideEffectError?.(err);
                await this.transport.sendText(input.buyerJid, disambigText);
              }
            }
          : () => this.transport.sendText(input.buyerJid, disambigText),
        aiMeta: useCarousel ? { carousel: cards.length } : undefined,
        reservedRef,
      });
      return;
    }

    if (decision.kind === "send_photos") {
      // C3: send the resolved listing photos as image messages, metered as ONE
      // message credit for the whole batch. Photos and billing were already
      // resolved/gated above (photos is non-empty here). The caption rides on
      // the FIRST image only; the rest are bare images. The whole loop lives in
      // the send thunk so a throw on ANY image aborts the batch with no charge.
      // D2b: append a localized AI-photo marker to the caption when any photo
      // in the batch is AI-enhanced.
      const anyAiEnhanced = photos.some((p) => p.aiEnhanced);
      const captionLocale = this.opts.detectLocale?.(input.text) ?? undefined;
      const marker = anyAiEnhanced
        ? ` ${getMessages(captionLocale ? chatToCatalogLocale(captionLocale) : this.opts.agentLocale).ai.aiPhotoMarker}`
        : "";
      const photoCaption = decision.caption
        ? `${decision.caption}${marker}`
        : decision.caption;
      await this.sendMeteredReply({
        buyerJid: input.buyerJid,
        sourceText: input.text,
        providerMessageId: input.providerMessageId,
        recordBody: photoCaption || "[photos]",
        send: async () => {
          for (let i = 0; i < photos.length; i++) {
            await this.transport.sendImage?.(
              input.buyerJid,
              photos[i]!.url,
              i === 0 ? photoCaption || undefined : undefined,
            );
          }
        },
        aiMeta: decision.aiMeta,
        reservedRef,
      });
      return;
    }

    if (decision.kind === "send_portfolio") {
      // ONE credit for the whole reply (card text + up to 3 cover photos).
      // Empty photo set still sends the card text — photos are garnish.
      const cards = decision.text;
      const media =
        (await this.opts.resolvePortfolioPhotos?.(decision.listingIds)) ?? [];
      await this.sendMeteredReply({
        buyerJid: input.buyerJid,
        sourceText: input.text,
        providerMessageId: input.providerMessageId,
        recordBody: cards,
        send: async () => {
          await this.transport.sendText(input.buyerJid, cards);
          for (const item of media.slice(0, 3)) {
            await this.transport.sendImage?.(
              input.buyerJid,
              item.url,
              item.caption || undefined,
            );
          }
        },
        aiMeta: decision.aiMeta,
        reservedRef,
      });
      return;
    }

    if (decision.kind === "send_video") {
      // INVARIANT: send_video is emitted ONLY by DemoConversationPolicy, which
      // is only constructed for a demo agent (isDemo), whose billing is the
      // no-op DemoBilling — so this branch is always $0. That's why it
      // deliberately skips the balance<=0 pre-gate + resolve-before-reserve
      // dance that send_photos needs: there is no billed path to protect. If
      // send_video is ever wired for a real (billed) agent, add those gates
      // here to match send_photos.
      // Demo-only: send the listing's pre-rendered AI video inline, metered as
      // ONE message credit (demo billing is a no-op, so $0). Resolve the actual
      // per-locale video file here; if none is resolvable, or the transport
      // can't send video, fall back to the caption as text (with the link when
      // we have one) so the buyer is never left with a silent dead-end. The
      // whole choreography lives in the send thunk so a throw aborts cleanly.
      const video = await this.opts.resolveListingVideo?.(
        input.buyerJid,
        decision.buyerLocale,
      );
      const canSendInline = Boolean(video?.url && this.transport.sendVideo);
      await this.sendMeteredReply({
        buyerJid: input.buyerJid,
        sourceText: input.text,
        providerMessageId: input.providerMessageId,
        recordBody: decision.caption || "[video]",
        send: async () => {
          if (video?.url && this.transport.sendVideo) {
            await this.transport.sendVideo(
              input.buyerJid,
              video.url,
              decision.caption || undefined,
            );
          } else if (video?.url) {
            await this.transport.sendText(
              input.buyerJid,
              decision.caption
                ? `${decision.caption}\n\n${video.url}`
                : video.url,
            );
          } else {
            // No resolvable video — still answer (the caption frames it) rather
            // than go silent. Rare: the demo seed always attaches a ready video.
            await this.transport.sendText(input.buyerJid, decision.caption);
          }
        },
        aiMeta: { ...(decision.aiMeta ?? {}), videoInline: canSendInline },
        reservedRef,
      });
      return;
    }

    if (decision.kind === "propose_video") {
      // MONEY-PATH: a buyer asked to SEE the listing video. We NEVER auto-send
      // media and NEVER auto-spend a video credit from a buyer chat. Resolve
      // whether a ready video exists; if so, PROPOSE it to the agent via the
      // Wave-1 reply-token approval flow (no charge yet — 1 message credit is
      // spent only on the agent's OK). If none exists, nudge the agent to
      // generate one and escalate the thread.
      const proposeLocale = this.opts.agentLocale;
      const video = await this.opts.resolveListingVideo?.(
        input.buyerJid,
        decision.buyerLocale,
      );
      if (video?.url) {
        const token = generateReplyToken();
        const agentMsg = `[#${token}] ${MEDIA_SEND_STRINGS[
          proposeLocale
        ].proposeVideo(
          decision.listingLabel,
        )}\n\n${APPROVAL_HINT[proposeLocale]}`;
        let sent = true;
        try {
          await this.transport.sendText(
            this.opts.routerContext.agentPersonalJid,
            agentMsg,
          );
        } catch (err) {
          this.opts.onSideEffectError?.(err);
          sent = false; // fall through to the nudge/escalation below
        }
        if (sent) {
          // Park a VIDEO approval: sentinel-prefixed pending draft so the OK path
          // runs a metered send_video, not a text relay. NO credit reserved/spent.
          await this.opts.storage.setPendingDraft(
            input.buyerJid,
            `${VIDEO_PENDING_PREFIX}${decision.caption}`,
          );
          await this.opts.storage.setReplyToken(input.buyerJid, token);
          await this.opts.messages?.recordOutbound(
            input.buyerJid,
            agentMsg,
            "escalation_out",
          );
          await this.opts.storage.setLastEscalated(input.buyerJid);
          await this.advanceMode(input.buyerJid, mode, "AI_DRAFTED"); // → reply_pending_approval
          return;
        }
      }
      // No ready video (or the proposal couldn't reach the agent): generate-nudge
      // + escalate so the human takes over and the buyer isn't left in silence.
      const deepLink = this.opts.appUrl
        ? `${this.opts.appUrl}/${proposeLocale}/app/listings/${decision.listingId}?tab=video`
        : "";
      const nudge = MEDIA_SEND_STRINGS[proposeLocale].noVideoNudge(
        decision.listingLabel,
        deepLink,
      );
      // Always send the nudge directly to the agent's personal JID via the
      // transport; fall back to outOfBandEscalate on transport failure.
      try {
        await this.transport.sendText(
          this.opts.routerContext.agentPersonalJid,
          nudge,
        );
      } catch (err) {
        this.opts.onSideEffectError?.(err);
        if (this.opts.outOfBandEscalate)
          await this.opts
            .outOfBandEscalate(nudge)
            .catch((e) => this.opts.onSideEffectError?.(e));
      }
      try {
        await this.opts.messages?.recordOutbound(
          input.buyerJid,
          nudge,
          "escalation_out",
        );
      } catch (err) {
        this.opts.onSideEffectError?.(err);
      }
      await this.advanceMode(input.buyerJid, mode, "AI_ESCALATED"); // → escalated
      const holdingChatLocale =
        decision.buyerLocale ?? this.opts.detectLocale?.(input.text);
      const holdingLocale = holdingChatLocale
        ? chatToCatalogLocale(holdingChatLocale)
        : this.opts.agentLocale;
      const holdingText = formatHoldingMessage(
        this.opts.agentName ?? "",
        holdingLocale,
      );
      await this.transport.sendText(input.buyerJid, holdingText);
      await this.opts.messages?.recordOutbound(
        input.buyerJid,
        holdingText,
        "out",
        { source: "ai_assist" },
      );
      await this.fireSideEffect(input.buyerJid, input.text);
      return;
    }

    if (decision.kind === "opt_out") {
      // Send a single acknowledgement in the detected locale, then mark the
      // thread terminal so future inbounds are dropped. We deliberately do
      // NOT escalate to the agent's personal channel — the buyer wants to
      // be left alone, escalating would be noise.
      await this.completeOptOut(input.buyerJid, mode, decision.ackText, {
        source: "ai_assist",
      });
      return;
    }

    // ── Escalation path (ESC-2/3/4 + WS-4) ──────────────────────────────────
    const now = this.opts.clock?.() ?? new Date();

    // ESC-2: only ping the personal channel (or out-of-band) once per window.
    const lastAt = await this.opts.storage.getLastEscalatedAt(input.buyerJid);
    const withinCooldown =
      lastAt !== null &&
      now.getTime() - lastAt.getTime() < ESCALATION_COOLDOWN_MS;

    // R4 / WS-4: the reply token MUST stay aligned with the most recent summary
    // the agent actually received. We only mint + persist a FRESH token when a
    // summary is genuinely delivered (i.e. NOT suppressed by the cooldown). On a
    // cooldown-suppressed re-escalation, generating a new token would rotate the
    // persisted value to something no summary ever carried, so an agent replying
    // to their last-received summary would mis-resolve (resolveByToken → null or
    // a different buyer). During cooldown we instead carry the EXISTING token
    // forward — re-arming it after advanceMode in case setMode('escalated')
    // rotated it in the Drizzle store.
    const existingToken = withinCooldown
      ? await this.opts.storage.getReplyToken(input.buyerJid)
      : null;
    const replyToken = withinCooldown ? existingToken : generateReplyToken();

    if (!withinCooldown) {
      const conversationId =
        (await this.opts.storage.getConversationId(input.buyerJid)) ??
        undefined;
      const escalateReason =
        decision.kind === "escalate" && decision.aiMeta?.escalateReason
          ? String(decision.aiMeta.escalateReason)
          : null;
      const systemNote =
        escalateReason === "no_active_listings"
          ? NO_ACTIVE_LISTING_NOTE[this.opts.agentLocale]
          : null;
      // Best effort: the preference line is a bonus, never a gate. A DB blip
      // must not cost the agent the ping itself.
      let extractedPrefs = null as Awaited<
        ReturnType<NonNullable<typeof this.opts.leadPrefsForBuyer>>
      > | null;
      if (this.opts.leadPrefsForBuyer) {
        try {
          extractedPrefs = await this.opts.leadPrefsForBuyer(input.buyerJid);
        } catch (err) {
          this.opts.onSideEffectError?.(err);
        }
      }
      const summary = formatEscalationSummary({
        buyerName: input.buyerName,
        contextLabel: await this.opts.contextLabelForBuyer(input.buyerJid),
        // Quote the RESOLVED text: for a voice note `input.text` is the
        // synthetic '[audio message]' placeholder, while effectiveText is the
        // transcript (provider-supplied or paid). formatter.ts still handles a
        // bare placeholder when neither transcript exists.
        buyerMessage: effectiveText,
        agentLocale: this.opts.agentLocale,
        agentTimezone: this.opts.agentTimezone ?? null,
        now,
        replyToken: replyToken ?? undefined,
        conversationId: conversationId ?? null,
        appUrl: this.opts.appUrl ?? null,
        buyerPhone: jidToE164(input.buyerJid),
        extractedPrefs,
        systemNote,
      });
      // Notify the agent — best effort. A failure here (e.g. the personal number
      // is outside WhatsApp's 24h window → OutsideWindowError) must NOT abort the
      // escalation: the buyer still gets the holding message and the thread still
      // advances to 'escalated' so the agent sees it in the inbox.
      const notifyAgent = async (): Promise<void> => {
        if (this.escalateViaWhatsApp) {
          try {
            await this.transport.sendText(
              this.opts.routerContext.agentPersonalJid,
              summary,
            );
            return;
          } catch (err) {
            this.opts.onSideEffectError?.(err);
            const tpl = this.opts.escalationTemplate;
            if (
              isOutsideWindowError(err) &&
              tpl &&
              this.transport.sendTemplate
            ) {
              try {
                await this.transport.sendTemplate(
                  this.opts.routerContext.agentPersonalJid,
                  {
                    name: tpl.name,
                    language: tpl.language,
                    bodyParameters: [flattenTemplateBodyParam(summary)],
                  },
                );
                return;
              } catch (tplErr) {
                this.opts.onSideEffectError?.(tplErr);
              }
            }
            // fall through to the email fallback below
          }
        }
        if (this.opts.outOfBandEscalate) {
          try {
            await this.opts.outOfBandEscalate(summary);
          } catch (err) {
            this.opts.onSideEffectError?.(err);
          }
        }
      };
      // A2: off-hours deferred escalation. When the decision is tagged
      // offHoursDeferred AND the enqueueDeferredEscalation hook is wired, hold the
      // agent summary until the next business-hour start (deferUntil epoch ms).
      // Best-effort: an enqueue failure falls back to an immediate ping so the
      // lead is never silently dropped. Non-deferred / unconfigured → immediate.
      const deferUntil =
        decision.kind === "escalate" && decision.offHoursDeferred
          ? decision.deferUntil
          : undefined;
      if (deferUntil && this.opts.enqueueDeferredEscalation) {
        try {
          await this.opts.enqueueDeferredEscalation(
            { userId: this.opts.routerContext.agentUserId, summary },
            deferUntil,
          );
        } catch (err) {
          this.opts.onSideEffectError?.(err);
          await notifyAgent(); // fail-open: fall back to an immediate ping
        }
      } else {
        await notifyAgent();
      }
      try {
        await this.opts.messages?.recordOutbound(
          input.buyerJid,
          summary,
          "escalation_out",
        );
      } catch (err) {
        this.opts.onSideEffectError?.(err);
      }
      try {
        await this.opts.storage.setLastEscalatedAt(input.buyerJid, now);
      } catch (err) {
        this.opts.onSideEffectError?.(err);
      }
    }

    // Mode + token written atomically by setMode('escalated') inside the
    // Drizzle store (R4); for the in-memory store the engine sets the token
    // explicitly so the two impls behave identically in tests.
    await this.advanceMode(input.buyerJid, mode, "AI_ESCALATED");
    // ESC-3 fail-safe: setReplyToken is a SECOND write after setMode already
    // armed mode='escalated' + its own (collision-retried) token. If this write
    // throws — e.g. a reply_token_unique collision against another currently
    // escalated thread in the 46,656-token space — the thread is already
    // escalated, so we must NOT let it abort the holding message + side effect
    // below. Isolate it the same way setLastEscalatedAt is isolated; the
    // setMode-written token remains a valid fallback for routing the agent's
    // reply.
    //
    // Token write. On the NON-cooldown path `replyToken` is the fresh value we
    // just embedded in the summary. On a cooldown-suppressed re-escalation we
    // re-arm the EXISTING token (the value the agent's last summary carried) so
    // it survives a setMode('escalated') rotation in the Drizzle store. When the
    // cooldown path has NO prior token (e.g. the thread was relayed back to auto,
    // which cleared it), we explicitly CLEAR the token rather than leave the
    // random one setMode('escalated') minted in the Drizzle store — an orphan
    // token no summary references would shadow nothing useful and only risks
    // mis-routing an agent reply that happened to collide with it.
    if (replyToken) {
      try {
        await this.opts.storage.setReplyToken(input.buyerJid, replyToken);
      } catch (err) {
        this.opts.onSideEffectError?.(err);
      }
    } else {
      try {
        await this.opts.storage.clearReplyToken(input.buyerJid);
      } catch (err) {
        this.opts.onSideEffectError?.(err);
      }
    }
    await this.opts.storage.setLastEscalated(input.buyerJid);

    // ESC-3: always acknowledge the buyer so they aren't left in silence while
    // the AI is muted — even during the personal-channel cooldown. This send is
    // reached ONLY on the TRANSITION into escalation: a buyer message arriving
    // while the thread is ALREADY 'escalated' short-circuits at the early-return
    // above (mode==='escalated'), so a repeat escalation never re-acks the buyer
    // — three identical "I'm passing this to {agent}" bubbles would read as spam
    // (2026-06-06 review, A2). `mode` is narrowed to 'auto' here.
    // ESC-3 (bug #4): the holding message is buyer-facing → use the BUYER's
    // language, not the agent's. Prefer the locale the policy detected for this
    // escalation (carried on the decision), else detect from the inbound text,
    // else the agent's market locale.
    const holdingChatLocale =
      (decision.kind === "escalate" ? decision.buyerLocale : undefined) ??
      this.opts.detectLocale?.(input.text);
    const holdingLocale = holdingChatLocale
      ? chatToCatalogLocale(holdingChatLocale)
      : this.opts.agentLocale;
    const noInventory =
      decision.kind === "escalate" &&
      decision.aiMeta?.escalateReason === "no_active_listings";
    let holdingText = noInventory
      ? formatNoInventoryHoldingMessage(
          this.opts.agentName ?? "",
          holdingLocale,
        )
      : formatHoldingMessage(this.opts.agentName ?? "", holdingLocale);
    // D4: prefix with AI self-identification when this is the first AI outbound
    // of any kind so even threads where the AI only ever escalates carry the
    // disclosure. Never throw — the disclosure check must not block the message.
    try {
      const hasPrior =
        (await this.opts.messages?.hasPriorAiOutbound(input.buyerJid)) ?? true;
      if (!hasPrior) {
        holdingText = `${formatFirstContactPrefix(this.opts.agentName ?? "", holdingLocale, this.opts.aiName ?? null)}\n\n${holdingText}`;
      }
    } catch {
      // disclosure check must never block the holding message
    }
    await this.transport.sendText(input.buyerJid, holdingText);
    await this.opts.messages?.recordOutbound(
      input.buyerJid,
      holdingText,
      "out",
      {
        source: "ai_assist",
        ...(decision.kind === "escalate" ? (decision.aiMeta ?? {}) : {}),
      },
    );

    await this.fireSideEffect(input.buyerJid, input.text);
  }

  /**
   * The shared metered-send choreography used by both the AI `answer` and the
   * `send_photos` branches of handleBuyer. It is a PURE extraction of the code
   * that previously lived inline in each branch — same ordering, same
   * error-handling, same billing idempotency:
   *
   *   read-receipt (AI-5, if providerMessageId; wrapped → onSideEffectError)
   *     → applyJitter (human cadence)
   *     → typing INSIDE try / typing-stop in finally (AI-5; both wrapped)
   *       → pre-send mode re-check (TK-1/IS-5): bail on
   *         paused/taken_over/opted_out/escalated — do not talk over the human
   *       → send() (BILL-1: confirmed-send only; on throw →
   *         onSideEffectError + return WITHOUT record/spend)
   *       → recordOutbound(buyerJid, recordBody, 'out')
   *       → billing.spend(outboundId) AFTER the send (idempotent on the
   *         outbound row id; never throws post-send — logged, not un-sent)
   *       → fireSideEffect (onBuyerHandled + usage-warning hook)
   *
   * The billing PRE-gate (balance<=0 → escalate) is intentionally NOT here — it
   * decides escalate-vs-send and must run before decision resolution. Only the
   * post-decision send choreography lives in this helper.
   *
   * WA-a (L45): when the caller has already RESERVED the credit atomically
   * before the send (`input.reservedRef` set), this helper does NOT spend again
   * post-send (the debit already happened); instead it REFUNDS that ref on any
   * path that does not actually send — a closed socket (send throw) or a
   * pre-send mode flip (the agent took over / the thread escalated in the jitter
   * window) — so a reserved-but-unsent turn never leaks a credit.
   */
  private async sendMeteredReply(input: {
    buyerJid: string;
    sourceText: string;
    providerMessageId?: string | null;
    recordBody: string;
    send: () => Promise<void>;
    aiMeta?: Record<string, unknown>;
    /**
     * WA-a: the per-turn ref already debited by the caller's atomic reserve.
     * When set, post-send `spend()` is skipped and the ref is REFUNDED if the
     * send is aborted (mode flip) or fails. Null/undefined → legacy post-send
     * `spend(outboundId)` path.
     */
    reservedRef?: string | null;
  }): Promise<void> {
    await applyJitter(this.opts.jitter);

    // Re-read durable conversation entitlement after jitter. A subscription
    // can be canceled while a reserved reply is waiting; denial must refund
    // that exact reservation once and perform zero provider/recording work.
    if (!(await this.hasFinalSendAccess(input.buyerJid))) {
      await this.refundReserved(input.reservedRef, input.buyerJid);
      return;
    }
    try {
      // AI-5: acknowledge receipt only after the final entitlement barrier.
      // This keeps a canceled account from making even cosmetic provider calls.
      if (input.providerMessageId) {
        try {
          await this.transport.sendRead?.(
            input.buyerJid,
            input.providerMessageId,
          );
        } catch (err) {
          this.opts.onSideEffectError?.(err);
        }
      }
      // AI-5: show 'composing' while we (would) be typing. This lives INSIDE the
      // try so the finally's typing-stop cleanup always runs, and is itself
      // wrapped → onSideEffectError: a transient sendPresenceUpdate failure must
      // not throw before the send and drop the buyer's reply.
      try {
        await this.transport.sendTyping?.(input.buyerJid);
      } catch (err) {
        this.opts.onSideEffectError?.(err);
      }
      // TK-1 / IS-5: re-read mode immediately before sending. The LLM call +
      // human-cadence jitter open a multi-second window in which the agent may
      // have taken over (web app or /take) or the thread may have escalated
      // (ESC-3). Honour it — do not talk over the human. The inbound is already
      // persisted above, so nothing is lost.
      const latest = await this.opts.storage.getMode(input.buyerJid);
      if (
        latest === "paused" ||
        latest === "taken_over" ||
        latest === "opted_out" ||
        latest === "escalated"
      ) {
        // WA-a: we reserved a credit but are NOT sending (the human took over /
        // the thread escalated in the jitter window) — refund it so the
        // reserved-but-unsent turn doesn't leak a credit.
        await this.refundReserved(input.reservedRef, input.buyerJid);
        return;
      }
      // BILL-1: meter on a CONFIRMED send only. If the send throws (429 / closed
      // socket) we never debit and the failure is surfaced — the buyer message
      // is already persisted, so it can be retried/escalated safely. For a photo
      // batch the loop lives inside the send thunk, so a throw on any image
      // aborts the whole batch here WITHOUT record/spend.
      try {
        await input.send();
      } catch (err) {
        this.opts.onSideEffectError?.(err);
        // WA-a: refund the pre-send reservation on a failed send so a closed
        // socket never leaks a credit (legacy path never spent, so no-op there).
        await this.refundReserved(input.reservedRef, input.buyerJid);
        return;
      }
      let outboundId: string | null | undefined = null;
      try {
        outboundId = await this.opts.messages?.recordOutbound(
          input.buyerJid,
          input.recordBody,
          "out",
          { source: "ai_assist", ...(input.aiMeta ?? {}) },
        );
      } catch (err) {
        // WA-a invariant (mirrored from spend() below): NEVER throw post-send.
        // The reply already reached the buyer, so a failed message-row write is
        // treated exactly like a null return (recordOutbound's contract is
        // `string | null`) — logged for observability, not propagated. An
        // uncaught throw here would bubble past the typing-stop finally into the
        // inbound handler. The reserved credit STAYS debited: the message WAS
        // delivered, so it is a legitimate charge (refunds happen only when the
        // send did NOT occur — the mode-flip and send-failure paths above).
        this.opts.onSideEffectError?.(err);
      }
      // Spend AFTER the send. Idempotent on the outbound row id, so a redelivery
      // can't double-charge. Never throw post-send — the message already went
      // out; a billing failure is logged, not un-sent.
      // WA-a: when the credit was already RESERVED atomically before the send,
      // the debit happened up front — do NOT spend again here. Confirm the
      // durable credit_operations row so reclaim never refunds a delivered turn.
      if (this.opts.billing && outboundId && !input.reservedRef) {
        try {
          await this.opts.billing.spend(outboundId, input.buyerJid);
        } catch (err) {
          this.opts.onSideEffectError?.(err);
        }
      }
      if (input.reservedRef && this.opts.billing?.confirm) {
        try {
          await this.opts.billing.confirm(input.reservedRef, input.buyerJid);
        } catch (err) {
          this.opts.onSideEffectError?.(err);
        }
      }
      if (this.opts.onAiReplySent) {
        try {
          await this.opts.onAiReplySent();
        } catch (err) {
          this.opts.onSideEffectError?.(err);
        }
      }
      await this.fireSideEffect(input.buyerJid, input.sourceText);
      return;
    } finally {
      // AI-5: always clear the typing indicator, even on the early return, so
      // the buyer's chat never gets stuck showing 'typing…'. Never rethrow here
      // — that would mask the real control-flow result.
      try {
        await this.transport.sendTypingStop?.(input.buyerJid);
      } catch (err) {
        this.opts.onSideEffectError?.(err);
      }
    }
  }

  /**
   * WA-a (L45): give back a credit that was atomically reserved before a send
   * which then did not happen (closed socket / mid-jitter mode flip). No-op when
   * no ref was reserved or when the billing adapter exposes no refund. Never
   * throws — a refund failure is surfaced for observability, not propagated.
   */
  private async refundReserved(
    reservedRef: string | null | undefined,
    buyerJid: string,
  ): Promise<void> {
    if (!reservedRef || !this.opts.billing?.refund) return;
    try {
      await this.opts.billing.refund(reservedRef, buyerJid);
    } catch (err) {
      this.opts.onSideEffectError?.(err);
    }
  }

  private async hasFinalSendAccess(buyerJid: string): Promise<boolean> {
    if (!this.opts.billing?.authorizeSend) return true;
    try {
      await this.opts.billing.authorizeSend(buyerJid);
      return true;
    } catch (err) {
      this.opts.onSideEffectError?.(err);
      return false;
    }
  }

  /**
   * Lane C: the agent approved sending the listing's existing video. Sending an
   * already-rendered video costs exactly ONE `message` credit (the video was paid
   * for at render time) — NEVER a video/Veo credit, and NEVER auto-spent without
   * this OK. Mirrors the send_photos money choreography: balance pre-gate →
   * atomic reserve (cross-buyer last-credit race) → sendMeteredReply (reserved
   * ref ⇒ no double-spend; auto-refund on mode-flip / send failure).
   */
  private async sendApprovedVideo(
    buyerJid: string,
    caption: string,
    mode: ConversationMode,
  ): Promise<void> {
    // Re-resolve at OK time (undefined locale → any ready video). The caption was
    // already localized at propose time.
    const video = await this.opts.resolveListingVideo?.(buyerJid, undefined);
    if (this.opts.billing) {
      const balance = await this.opts.billing.balance(buyerJid);
      if (balance <= 0) {
        await this.notifyAgentNoCredits();
        await this.opts.storage.clearPendingDraft(buyerJid);
        await this.advanceMode(buyerJid, mode, "AGENT_APPROVED");
        return;
      }
    }
    let reservedRef: string | null = null;
    if (this.opts.billing?.reserve) {
      const token = await this.opts.storage.getReplyToken(buyerJid);
      const baseRef = `wa-video:${this.opts.routerContext.agentUserId}:${buyerJid}:${token ?? "na"}`;
      const ref = this.opts.billing.nextAttemptRef
        ? await this.opts.billing.nextAttemptRef(baseRef)
        : baseRef;
      let reserved = false;
      try {
        reserved = await this.opts.billing.reserve(ref, buyerJid);
      } catch (err) {
        this.opts.onSideEffectError?.(err);
        reserved = false;
      }
      if (reserved) {
        reservedRef = ref;
      } else {
        // Lost the last-credit race (another buyer's OK debited it first).
        await this.notifyAgentNoCredits();
        await this.opts.storage.clearPendingDraft(buyerJid);
        await this.advanceMode(buyerJid, mode, "AGENT_APPROVED");
        return;
      }
    }
    await this.sendMeteredReply({
      buyerJid,
      sourceText: caption,
      providerMessageId: null,
      recordBody: caption || "[video]",
      send: async () => {
        if (video?.url && this.transport.sendVideo) {
          await this.transport.sendVideo(
            buyerJid,
            video.url,
            caption || undefined,
          );
        } else if (video?.url) {
          await this.transport.sendText(
            buyerJid,
            caption ? `${caption}\n\n${video.url}` : video.url,
          );
        } else {
          // Edge: the video vanished between propose and OK — never silent, send
          // the (already localized) caption as text. Still one message credit.
          await this.transport.sendText(buyerJid, caption);
        }
      },
      aiMeta: {
        videoApproved: true,
        videoInline: Boolean(video?.url && this.transport.sendVideo),
      },
      reservedRef,
    });
    await this.opts.storage.clearPendingDraft(buyerJid);
    await this.advanceMode(buyerJid, mode, "AGENT_APPROVED");
  }

  /** Tell the agent (command channel) auto-replies are paused for lack of
   *  message credits. Best-effort; no-ops when personal JID is missing. */
  private async notifyAgentNoCredits(): Promise<void> {
    const jid = this.opts.routerContext.agentPersonalJid;
    if (!jid) return;
    try {
      await this.transport.sendText(
        jid,
        MEDIA_SEND_STRINGS[this.opts.agentLocale].noCredits,
      );
    } catch (err) {
      this.opts.onSideEffectError?.(err);
    }
  }

  /** Same as notifyAgentNoCredits but at most once per TTL (see field docs). */
  private async notifyAgentNoCreditsThrottled(): Promise<void> {
    const now = Date.now();
    if (
      now - this.lastOutOfCreditsNotifyAt <
      Engine.OUT_OF_CREDITS_NOTIFY_TTL_MS
    ) {
      return;
    }
    this.lastOutOfCreditsNotifyAt = now;
    await this.notifyAgentNoCredits();
  }

  private async fireSideEffect(buyerJid: string, text: string): Promise<void> {
    const hook = this.opts.onBuyerHandled;
    if (hook) {
      try {
        await hook({ buyerJid, text });
      } catch (err) {
        this.opts.onSideEffectError?.(err);
      }
    }
    // Fire the 80% usage warning check after each buyer message.
    if (this.opts.usageWarning) {
      try {
        await this.opts.usageWarning.checkAndWarn(buyerJid);
      } catch (err) {
        this.opts.onSideEffectError?.(err);
      }
    }
  }


  private async handleClassifiedCommand(classified: {
    text: string;
    quotedMessageId: string | null;
    nonTextKind: string | null;
    media: InboundMedia | null;
    providerTranscript: string | null;
  }): Promise<void> {
    if (classified.nonTextKind !== "audio") {
      await this.handleCommand(classified.text, classified.quotedMessageId, false);
      return;
    }
    // The agent dictated. Prefer the transcript the provider already shipped;
    // only pay for one when it did not. A voice note we cannot turn into text is
    // dropped with a nudge rather than guessed at.
    let text = classified.providerTranscript?.trim() ?? "";
    if (!text && classified.media && this.opts.processInboundMedia) {
      try {
        const out = await this.opts.processInboundMedia(classified.media, {
          userId: this.opts.routerContext.agentUserId,
          mode: "command",
          transcribe: true,
          describe: false,
          complianceOnly: false,
        });
        text = out.transcript?.trim() ?? "";
      } catch (err) {
        this.opts.onSideEffectError?.(err);
      }
    }
    if (!text) {
      await this.sendClarifyingNudge();
      return;
    }
    await this.handleCommand(text, classified.quotedMessageId, true);
  }

  private async handleCommand(
    text: string,
    quotedMessageId: string | null = null,
    dictated = false,
  ): Promise<void> {
    if (this.opts.interceptCommand) {
      let consumed = false;
      try {
        consumed = await this.opts.interceptCommand(text);
      } catch (err) {
        this.opts.onSideEffectError?.(err);
      }
      if (consumed) return;
    }
    const parsed = parseAgentReply(text);
    // Speech is how agents take notes, not how they compose a message to a
    // customer. A dictation that is not an exact command phrase is a NOTE, so a
    // muttered observation can never be relayed to the buyer by accident.
    const intent =
      dictated && parsed.kind === "relay"
        ? { kind: "note" as const, text: parsed.text }
        : parsed;

    // Lead availability is agent-scoped (not buyer-scoped): handle it without
    // resolving a buyer thread, so /away works even with no open escalations.
    if (intent.kind === "available" || intent.kind === "unavailable") {
      await this.handleAvailabilityIntent(intent.kind === "available");
      return;
    }
    // H8 / 5.2: /help is also agent-scoped — a first agent probing the command
    // line must get a usage summary even with zero open escalations (the old
    // `case "help": return` path was silence, indistinguishable from a break).
    if (intent.kind === "help") {
      await this.handleHelpCommand();
      return;
    }

    const buyerJid = await this.resolveCommandTarget(
      text,
      quotedMessageId,
      intent.kind === "relay" || intent.kind === "note",
    );
    if (!buyerJid) return; // nudge already sent (or no escalation at all)

    const mode = await this.opts.storage.getMode(buyerJid);

    switch (intent.kind) {
      case "relay": {
        if (intent.text.length === 0) return;
        // A2: draft-to-approve intercept. If the thread is parked awaiting
        // agent approval and the agent sent a bare approval word (OK / dale /
        // sí / yes / listo / etc.), relay the stored AI draft to the buyer
        // (already metered at draft time — relay is free) and advance to 'auto'.
        // Any other text = manual override: clear the draft and fall through to
        // the normal relay path below, which records 'agent_reply_in' and
        // advances to 'auto' via AGENT_RELAYED.
        if (mode === "reply_pending_approval") {
          const draft = await this.opts.storage.getPendingDraft(buyerJid);
          // Lane C money-path: a sentinel-prefixed pending draft is a parked VIDEO
          // send proposal. A bare OK runs the metered send_video; any other text
          // drops the proposal and falls through to the manual-override relay.
          const videoCaption =
            draft && draft.startsWith(VIDEO_PENDING_PREFIX)
              ? draft.slice(VIDEO_PENDING_PREFIX.length)
              : null;
          if (isApprovalReply(intent.text) && videoCaption !== null) {
            await this.sendApprovedVideo(buyerJid, videoCaption, mode);
            return;
          }
          if (isApprovalReply(intent.text) && draft) {
            await applyJitter(this.opts.jitter);
            // PIPE-09: meter on buyer-facing approve send (draft-to-agent was free).
            // sendMeteredReply spends after a successful buyer send (outbound id).
            await this.sendMeteredReply({
              buyerJid,
              sourceText: intent.text,
              providerMessageId: undefined,
              recordBody: draft,
              send: () => this.transport.sendText(buyerJid, draft),
              aiMeta: { source: "ai_assist", approvedDraft: true },
              reservedRef: null,
            });
            await this.opts.storage.clearPendingDraft(buyerJid);
            await this.advanceMode(buyerJid, mode, "AGENT_APPROVED");
            return;
          }
          // Manual override: drop the parked draft, relay the agent's own words.
          await this.opts.storage.clearPendingDraft(buyerJid);
        }
        // Phase 7 (Gap B): translate the agent's plain-language reply into the
        // buyer's detected locale before relaying. The translator is fail-safe
        // (returns the original text on any LLM error, with translationFailed
        // set) and a near no-op when the agent already wrote in the buyer's
        // language. When no translator is wired (unit tests), the text is
        // relayed verbatim.
        let relayText = intent.text;
        let translationFailed = false;
        if (this.opts.translateRelay) {
          try {
            const translated = normalizeRelayResult(
              await this.opts.translateRelay({
                buyerJid,
                agentReply: intent.text,
              }),
            );
            relayText = translated.text;
            translationFailed = translated.translationFailed;
          } catch (err) {
            // Belt-and-suspenders — the translator is meant to be fail-safe,
            // but a thrown error must never drop the agent's reply.
            this.opts.onSideEffectError?.(err);
            relayText = intent.text;
            translationFailed = true;
          }
        }
        // Gap J: optionally sign the relay with the agent's display name so the
        // buyer sees the agent — not a generic brand — speaking on the thread.
        relayText = this.signRelay(relayText);
        // Apply the SAME human-cadence jitter AI replies use so a relayed
        // message doesn't land suspiciously instantly after the buyer's note.
        await applyJitter(this.opts.jitter);
        if (!(await this.hasFinalSendAccess(buyerJid))) return;
        await this.transport.sendText(buyerJid, relayText);
        // TK-8: an agent relay from their personal phone is NOT an AI answer.
        // Record it as 'agent_reply_in' so the history loader
        // (conversation-lookup-drizzle.ts) excludes it from the AI's view of
        // the chat instead of replaying it as the bot's own line. We record the
        // TRANSLATED text — that's what the buyer actually received. H8/5.2:
        // when translation failed we flag the row so the inbox can surface it.
        await this.opts.messages?.recordOutbound(
          buyerJid,
          relayText,
          "agent_reply_in",
          translationFailed ? { translationFailed: true } : null,
        );
        if (translationFailed) {
          await this.notifyAgentTranslationFailed();
        }
        await this.advanceMode(buyerJid, mode, "AGENT_RELAYED");
        return;
      }
      case "note": {
        if (intent.text.length === 0) return;
        const saved =
          (await this.opts.appendAgentNote?.(buyerJid, intent.text)) ?? false;
        const strings = MEDIA_SEND_STRINGS[this.opts.agentLocale];
        await this.transport.sendText(
          this.opts.routerContext.agentPersonalJid,
          saved ? strings.noteSaved(intent.text) : strings.noteNoLead,
        );
        return;
      }
      case "takeover":
        await this.advanceMode(buyerJid, mode, "AGENT_TOOK_OVER");
        return;
      case "handback":
        await this.advanceMode(buyerJid, mode, "AGENT_HANDED_BACK");
        return;
      case "pause":
        await this.advanceMode(buyerJid, mode, "AGENT_PAUSED");
        return;
      case "resume":
        await this.advanceMode(buyerJid, mode, "AGENT_RESUMED");
        return;
      // "help" / "available" / "unavailable" are handled above (before buyer resolution).
    }
  }

  /**
   * H8 / 5.2: localized command-line usage for a nervous first agent. Defined
   * INLINE (not in packages/i18n) to keep this change confined to wa-runner —
   * mirrors handleAvailabilityIntent / sendNoPendingNote.
   */
  private async handleHelpCommand(): Promise<void> {
    const HELP: Record<Locale, string> = {
      en: [
        "Commands:",
        "/help — show this message",
        "/take or /takeover — take over the chat (AI stops replying)",
        "/handback — hand the chat back to the AI",
        "/pause — pause the AI on this thread",
        "/resume — resume the AI on this thread",
        "/away — pause new leads",
        "/back — resume new leads",
        "/note <text> — save a private note on the lead",
        "Or just reply with your answer to relay it to the buyer (include [#ABC] when several chats are open).",
      ].join("\n"),
      "es-AR": [
        "Comandos:",
        "/help — mostrar este mensaje",
        "/take o /takeover — tomá el chat (la IA deja de responder)",
        "/handback — devolvé el chat a la IA",
        "/pause — pausá la IA en este hilo",
        "/resume — reactivá la IA en este hilo",
        "/away — pausá leads nuevos",
        "/back — reactivá leads nuevos",
        "/nota <texto> — guardá una nota privada en el lead",
        "O respondé con tu respuesta para reenviarla al comprador (incluí [#ABC] si hay varios chats abiertos).",
      ].join("\n"),
      "pt-BR": [
        "Comandos:",
        "/help — mostrar esta mensagem",
        "/take ou /takeover — assuma o chat (a IA para de responder)",
        "/handback — devolva o chat para a IA",
        "/pause — pause a IA neste fio",
        "/resume — retome a IA neste fio",
        "/away — pause novos leads",
        "/back — retome novos leads",
        "/nota <texto> — salve uma nota privada no lead",
        "Ou responda com sua resposta para reenviar ao comprador (inclua [#ABC] quando houver vários chats abertos).",
      ].join("\n"),
    };
    await this.transport.sendText(
      this.opts.routerContext.agentPersonalJid,
      HELP[this.opts.agentLocale],
    );
  }

  /**
   * Persist the opt-out BEFORE acknowledging it. A failed ack (network, 24h
   * window) must never leave a buyer who said STOP on the send list.
   */
  private async completeOptOut(
    buyerJid: string,
    mode: ConversationMode,
    ackText: string,
    aiMeta: Record<string, unknown>,
  ): Promise<void> {
    await this.advanceMode(buyerJid, mode, "BUYER_OPTED_OUT");
    try {
      await this.transport.sendText(buyerJid, ackText);
      await this.opts.messages?.recordOutbound(buyerJid, ackText, "out", aiMeta);
    } catch (err) {
      this.opts.onSideEffectError?.(err);
    }
  }

  /**
   * H8 / 5.2: tell the agent on the command channel that their relay went out
   * in the original language because translation failed. Keep the fail-safe
   * send to the buyer; this is the signal that was previously missing.
   */
  private async notifyAgentTranslationFailed(): Promise<void> {
    const MSG: Record<Locale, string> = {
      en: "I relayed your reply to the buyer, but translation failed — they received it in the language you typed.",
      "es-AR":
        "Reenvié tu respuesta al comprador, pero falló la traducción — la recibieron en el idioma en que la escribiste.",
      "pt-BR":
        "Reenviei sua resposta ao comprador, mas a tradução falhou — eles receberam no idioma em que você escreveu.",
    };
    await this.transport.sendText(
      this.opts.routerContext.agentPersonalJid,
      MSG[this.opts.agentLocale],
    );
  }

  /**
   * Flip accepting_leads and confirm on the personal command channel.
   * Personal workspaces get a "you are not in a team" reply, never a silent
   * no-op.
   */
  private async handleAvailabilityIntent(accepting: boolean): Promise<void> {
    const locale = this.opts.agentLocale;
    const OK: Record<Locale, { on: string; off: string }> = {
      en: {
        on: "You are back in the lead rotation.",
        off: "You are paused. New buyers will skip you until you say you are available again.",
      },
      "es-AR": {
        on: "Volviste a la rotación de contactos.",
        off: "Estás en pausa. Los compradores nuevos te saltean hasta que digas que estás disponible.",
      },
      "pt-BR": {
        on: "Você voltou para a rotação de contatos.",
        off: "Você está em pausa. Novos compradores vão pular você até você dizer que está disponível de novo.",
      },
    };
    const NOT_TEAM: Record<Locale, string> = {
      en: "You are not in a team, so lead availability does not apply.",
      "es-AR": "No estás en un equipo, así que la disponibilidad de contactos no aplica.",
      "pt-BR": "Você não está em uma equipe, então a disponibilidade de contatos não se aplica.",
    };

    if (!this.opts.setLeadAvailability) {
      // Unit tests / engines without the hook: quiet no-op.
      return;
    }
    try {
      const result = await this.opts.setLeadAvailability(accepting);
      const body =
        result === "not_in_team"
          ? NOT_TEAM[locale]
          : accepting
            ? OK[locale].on
            : OK[locale].off;
      await this.transport.sendText(
        this.opts.routerContext.agentPersonalJid,
        body,
      );
    } catch (err) {
      this.opts.onSideEffectError?.(err);
    }
  }

  /**
   * WS-4 resolution order, never a guess:
   *  1. explicit reply token in the message
   *  2. Baileys quoted-message id
   *  3. exactly one escalated thread → safe single-thread fallback
   *  4. >1 escalated, ambiguous → clarifying nudge + no-op
   *  5. zero escalated + a free-text relay → "no pending buyer" note (Gap B)
   *
   * Phase 7 (Gap B): `isFreeTextRelay` lets the resolver distinguish a plain
   * note the agent typed ("ok thanks") from a slash command. When there is
   * NOTHING pending and the agent typed a free-text note, we reply on the
   * command channel that there's no buyer waiting instead of silently
   * swallowing it — so the agent isn't left wondering whether it routed.
   */
  private async resolveCommandTarget(
    text: string,
    quotedMessageId: string | null,
    isFreeTextRelay = false,
  ): Promise<string | null> {
    const token = extractReplyToken(text);
    if (token) {
      const byToken = await this.opts.storage.resolveByToken(token);
      if (byToken) return byToken;
      await this.sendClarifyingNudge();
      return null;
    }

    if (quotedMessageId) {
      const byQuote =
        await this.opts.storage.resolveByMessageId(quotedMessageId);
      if (byQuote) return byQuote;
    }

    const escalatedCount = await this.opts.storage.getActiveEscalatedCount();
    if (escalatedCount <= 1) {
      // Exactly one (or zero) escalated thread → unambiguous. getLastEscalated
      // returns null when nothing is escalated, so the command no-ops safely.
      const target = await this.opts.storage.getLastEscalated();
      if (!target) {
        if (isFreeTextRelay) {
          // Nothing is pending and the agent typed a free-text note — let them
          // know it didn't route anywhere rather than dropping it in silence.
          await this.sendNoPendingNote();
        }
        return null;
      }
      // WS-4 / TOCTOU (WA-b): getActiveEscalatedCount() and getLastEscalated()
      // are two independent reads. If a SECOND buyer escalated in the gap
      // between them, the count we observed (<=1) is stale and getLastEscalated()
      // now points at the most-recently-escalated thread — which may NOT be the
      // buyer the agent meant, so relaying their (buyer-specific) reply there
      // would leak it to the wrong buyer. Re-read the count AFTER resolving the
      // target; if it is no longer unambiguous, drop the auto-target and nudge
      // the agent to tag their reply instead of mis-routing it.
      const recount = await this.opts.storage.getActiveEscalatedCount();
      if (recount > 1) {
        await this.sendClarifyingNudge();
        return null;
      }
      return target;
    }

    await this.sendClarifyingNudge();
    return null;
  }

  private async sendClarifyingNudge(): Promise<void> {
    const nudge = getMessages(this.opts.agentLocale).waCommand.replyNudge;
    await this.transport.sendText(
      this.opts.routerContext.agentPersonalJid,
      nudge,
    );
  }

  /**
   * Phase 7 (Gap B): tells the agent on the command channel that there is no
   * buyer currently waiting for a reply, so a free-text note routes nowhere.
   * Localized inline (NOT via the i18n catalog) to keep this change confined
   * to wa-runner — the web i18n catalogs are owned by a parallel worker.
   */
  /**
   * Gap J (WhatsApp half): append the agent's display name as a signature to a
   * buyer-facing relay when enabled. No-op when disabled, when no agent name is
   * set, or when the text already ends with the signature (idempotent).
   */
  private signRelay(text: string): string {
    if (!this.opts.signRelaysWithAgentName) return text;
    const name = (this.opts.agentName ?? "").trim();
    if (name.length === 0) return text;
    const signature = `— ${name}`;
    if (text.trimEnd().endsWith(signature)) return text;
    return `${text}\n${signature}`;
  }

  private async sendNoPendingNote(): Promise<void> {
    const NOTES: Record<Locale, string> = {
      "es-AR":
        "No hay ningún comprador esperando respuesta ahora mismo, así que no reenvié ese mensaje.",
      "pt-BR":
        "Não há nenhum comprador aguardando resposta agora, então não encaminhei essa mensagem.",
      en: "There's no buyer waiting for a reply right now, so I didn't forward that message.",
    };
    await this.transport.sendText(
      this.opts.routerContext.agentPersonalJid,
      NOTES[this.opts.agentLocale],
    );
  }

  private async advanceMode(
    buyerJid: string,
    from: ConversationMode,
    event: Parameters<typeof transition>[1],
  ): Promise<void> {
    // TK-3: a takeover keeps the thread addressable by its existing reply token
    // so the agent can /handback or /pause that SAME thread by token while >1
    // is in flight. setMode(non-escalated) nulls the token in both stores, so we
    // capture it first and re-arm it after the write. Every other transition
    // returns the thread to auto / a terminal state, where the token must be
    // freed (see below).
    const carryToken =
      event === "AGENT_TOOK_OVER"
        ? await this.opts.storage.getReplyToken(buyerJid)
        : null;

    const next = transition(from, event);
    if (next !== from) {
      await this.opts.storage.setMode(buyerJid, next);
    }

    if (event === "AGENT_TOOK_OVER") {
      if (carryToken) {
        await this.opts.storage.setReplyToken(buyerJid, carryToken);
      }
      return;
    }

    // Free the token slot whenever the thread leaves escalated so a future
    // escalation for the same buyer can claim a fresh token (the partial-unique
    // constraint would otherwise block it).
    if (
      event === "AGENT_RELAYED" ||
      event === "AGENT_HANDED_BACK" ||
      event === "AGENT_PAUSED" ||
      event === "AGENT_RESUMED" ||
      event === "BUYER_OPTED_OUT"
    ) {
      await this.opts.storage.clearReplyToken(buyerJid);
    }
  }

  dispose(): void {
    this.debouncer?.dispose();
  }
}

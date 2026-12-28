import {
  buildDisambiguation,
  detectHumanIntent,
  detectInventoryIntent,
  asksForMediaFirst,
  detectViewingIntent,
  shouldDeferViewingShortCircuit,
  detectOptOut,
  detectOptOutLocale,
  detectVisitChange,
  isBareCancel,
  detectVideoIntent,
  handleInbound,
  isNoneOfTheseReply,
  isWithinBusinessHours,
  renderQualificationBlock,
  nextBusinessHourStart,
  type HistoryEntry,
  type LlmClient,
  type PortfolioCandidate,
} from '@reeltor/conversation';
import { MEDIA_SEND_STRINGS } from './media-send-strings';
import type { Listing } from '@reeltor/db';
import { mergeQualificationQuestions, type MarketCode } from '@reeltor/listings';
import { parseBusinessHours } from '@reeltor/db';
import { getMessages, type Locale } from '@reeltor/i18n';
import { formatFirstContactPrefix } from './formatter';
import { rosterLabels, type ActiveListingSummary } from './listing-anchor';
import type { EscalationPolicy, PolicyDecision, SentMeta } from './policy';

type ChatLocale = 'es' | 'en' | 'pt';

function chatToCatalogLocale(locale: ChatLocale): Locale {
  if (locale === 'es') return 'es-AR';
  if (locale === 'pt') return 'pt-BR';
  return 'en';
}

function catalogToChatLocale(locale: Locale): ChatLocale {
  if (locale === 'es-AR') return 'es';
  if (locale === 'pt-BR') return 'pt';
  return 'en';
}

/** What became of a request to visit another listing than the thread's. */
export interface FollowedListing {
  /** They want to visit the listing the thread is about now. */
  moved: boolean;
  /** It could be any of these. */
  unclear?: ActiveListingSummary[];
  /** None of those we asked about. */
  none?: boolean;
}

export interface ConversationContext {
  agentName: string;
  agentBio: string | null;
  /**
   * Optional ~120-word voice/tone summary for the agent. NULL → AI uses the
   * default system prompt (no change in behavior).
   */
  toneSummary?: string | null;
  conversationId: string;
  listing: Listing;
  history: HistoryEntry[];
  buyerName: string | null;
  /**
   * AI-10: the agent's market locale, used as the locale prior for ambiguous
   * buyer messages. Optional — omit to keep the previous 'en' fallback.
   */
  agentMarketLocale?: ChatLocale;
  /**
   * Persisted locale of this conversation (conversations.buyerLocale). Used as
   * the first fallback when the current message + history score zero — wins
   * over agentMarketLocale so the reply language never silently flips to en
   * mid-thread on a terse ack.
   */
  conversationLocale?: ChatLocale;
  /**
   * D4b: true when the last AI outbound is >30 days old. Forces the AI
   * self-identification prefix on the next answer (even mid-thread) so a
   * returning buyer sees the disclosure they may have forgotten.
   */
  redisclose?: boolean;
  /** Raw agent_profile.rental_requirements jsonb. */
  rentalRequirements?: unknown;
  /**
   * Task 12 — interview steering fields. Passed through to handleInbound →
   * buildPrompt. NULL/absent → no change to the system prompt.
   */
  focus?: 'buyer_side' | 'listing_side' | 'both' | null;
  city?: string | null;
  specialty?: string | null;
  /** A1: raw agent_profile.agent_knowledge jsonb. Forwarded to handleInbound. */
  agentKnowledge?: unknown;
  /** A2: raw agent_profile.business_hours TEXT (JSON-string column value) +
   *  IANA timezone. Converted once here via @reeltor/db's parseBusinessHours. */
  agentBusinessHours?: string | null;
  agentTimezone?: string | null;
  /** A2: 'auto' (send directly — default) | 'suggest' (draft-to-approve). */
  autonomyLevel?: 'auto' | 'suggest';
  /** 0115: the assistant's own name and coarse tone. Null → today's behaviour. */
  aiName?: string | null;
  aiTone?: string | null;
  /** 0116: raw agent_profile.qualification_questions jsonb + market for registry merge. */
  qualificationQuestions?: { key: string; label: string; enabled: boolean }[] | null;
  market?: string | null;
}

export type ConversationLookup = (
  buyerJid: string,
) => Promise<ConversationContext | null>;

export interface ConversationHandlerPolicyOptions {
  /** Null when no model is configured: handleInbound answers from facts. */
  llm: LlmClient | null;
  /** Stronger model consulted only when `llm` is uncertain (see handleInbound). */
  escalationLlm?: LlmClient;
  lookup: ConversationLookup;
  confidenceThreshold?: number;
  /** The buyer has a visit ahead. */
  hasVisitAhead?: (buyerJid: string) => Promise<boolean>;
  /** Visit times wait for their pick. */
  timesOffered?: (conversationId: string, listingId: string) => Promise<boolean>;
  /** Loads the disambiguation roster when the conversation isn't anchored and the
   *  agent has >1 active listing. Returns null when disambiguation doesn't apply. */
  loadDisambiguation?: (
    buyerJid: string,
  ) => Promise<{
    locale: ChatLocale;
    listings: { id: string; label: string }[];
    /** How many the buyer can pick from, when they were asked already. */
    asked: number | null;
    autonomyLevel?: 'auto' | 'suggest';
  } | null>;
  /**
   * Loads buyer-safe portfolio candidates for an inventory-intent turn. Returns
   * [] or null to keep today's single-listing behaviour. Called ONLY when
   * detectInventoryIntent fires, so ordinary turns cost exactly what they do now.
   */
  loadPortfolio?: (args: {
    userId: string;
    buyerJid: string;
    excludeListingId: string | null;
    locale: ChatLocale;
  }) => Promise<PortfolioCandidate[] | null>;
  /**
   * Count of the agent's Active non-sample listings. Used when lookup fails
   * to tag escalations with `no_active_listings` so the agent gets a clear
   * "set a listing to Active" note instead of a bare handoff.
   */
  countActiveListings?: () => Promise<number>;
  /** T1 observability: called with every decision (after it is resolved) so the
   *  composition layer can feed the escalation-rate monitor + malformed alert.
   *  Errors in the hook are swallowed — observability must never break replies. */
  onDecision?: (decision: PolicyDecision) => void;
  /**
   * "Quiero visitar la de Belgrano" in a thread about another listing: move the
   * thread to the one they name.
   */
  followNamedListing?: (buyerJid: string, ownWords: string) => Promise<FollowedListing>;
  /** Proactive in-chat viewing booking. Resolved per-call with the conversation's
   *  locale. Returns an answer to short-circuit the LLM, or null to defer. */
  decideViewing?: (args: {
    userId: string; buyerJid: string; conversationId: string; listingId: string | null;
    text: string; locale: ChatLocale;
    /** They named the listing they want to visit. */
    wantsToVisit: boolean;
  }) => Promise<
    | {
        kind: 'answer';
        text: string;
        sentMeta?: SentMeta;
        settled?: boolean;
      }
    | { kind: 'escalate'; reason?: string; text?: string }
    | null
  >;
  /** A2: injectable now() so off-hours tests are deterministic. Default real clock. */
  clock?: () => Date;
}

export class ConversationHandlerPolicy implements EscalationPolicy {
  constructor(private readonly opts: ConversationHandlerPolicyOptions) {}

  async decide({
    buyerJid,
    text,
    ownWords = text,
  }: {
    buyerJid: string;
    text: string;
    ownWords?: string;
  }): Promise<PolicyDecision> {
    // Opt-out is honored BEFORE any listing resolution, and is DB-INDEPENDENT:
    // detection runs on the message text alone, so a STOP is opted out even if
    // the conversation lookup later fails (a DB hiccup must never downgrade an
    // opt-out into a "talk to a human" escalation — CAN-SPAM / PRODUCT.md require
    // it honored instantly). Checking it first also guarantees opt-out wins over
    // disambiguation, the human-intent gate, and the viewing short-circuit.
    const hasVisitAhead =
      (await this.opts.hasVisitAhead?.(buyerJid).catch(() => false)) ?? false;
    const aboutVisit = hasVisitAhead && detectVisitChange(ownWords);
    if (detectOptOut(ownWords) && !(aboutVisit && isBareCancel(ownWords))) {
      // Only a word of one language ("baja", "sair") names the language itself;
      // the rest needs the thread's. The lookup is best-effort: its failure
      // degrades the language of the goodbye, never the opt-out.
      const ctx = await this.opts.lookup(buyerJid).catch(() => null);
      const locale =
        detectOptOutLocale(ownWords, ctx?.conversationLocale ?? ctx?.agentMarketLocale) ?? 'en';
      const ackText = getMessages(chatToCatalogLocale(locale)).ai.optOutAck;
      const decision: PolicyDecision = { kind: 'opt_out', ackText };
      try { this.opts.onDecision?.(decision); } catch { /* observability only */ }
      return decision;
    }

    const { moved, unclear, none }: FollowedListing =
      (!aboutVisit &&
        (await this.opts.followNamedListing?.(buyerJid, ownWords))) || { moved: false };
    if (none) {
      const decision: PolicyDecision = {
        kind: 'escalate',
        aiMeta: { escalateReason: 'roster_no_match' },
      };
      try { this.opts.onDecision?.(decision); } catch { /* observability only */ }
      return decision;
    }
    const ctx = await this.opts.lookup(buyerJid);
    if (ctx && unclear) {
      const locale = ctx.conversationLocale ?? ctx.agentMarketLocale ?? 'en';
      const decision: PolicyDecision = {
        kind: 'disambiguate',
        text: buildDisambiguation({
          listings: rosterLabels(unclear, locale).map((label) => ({ label })),
          locale,
        }),
        buyerLocale: locale,
        aiMeta: {
          choices: { of: 'listings', ids: unclear.map((l) => l.id), toVisit: true },
        } satisfies SentMeta,
        listingId: ctx.listing.id,
        requiresApproval: ctx.autonomyLevel === 'suggest',
      };
      try { this.opts.onDecision?.(decision); } catch { /* observability only */ }
      return decision;
    }
    if (!ctx) {
      // A deterministic "I want a human" request must reach the human even when
      // the thread can't be resolved — never a "which property?" prompt. (When
      // ctx exists, handleInbound runs this gate with full locale priors.)
      if (detectHumanIntent(ownWords)) {
        const decision: PolicyDecision = { kind: 'escalate' };
        try { this.opts.onDecision?.(decision); } catch { /* observability only */ }
        return decision;
      }
      const dis = await this.opts.loadDisambiguation?.(buyerJid);
      let decision: PolicyDecision;
      if (dis?.asked && isNoneOfTheseReply(ownWords, dis.asked)) {
        // Escape hatch: the buyer says none of the shown properties is theirs.
        // Re-asking the same question loops forever and anchoring on a stray
        // token anchors PERMANENTLY to the wrong listing, so hand off to the
        // human with a labelled reason.
        decision = { kind: 'escalate', aiMeta: { escalateReason: 'roster_no_match' } };
      } else if (dis && dis.listings.length > 1) {
        decision = {
          kind: 'disambiguate',
          text: buildDisambiguation({
            listings: dis.listings,
            locale: dis.locale,
          }),
          // Carry the locale so the engine can localize the first-contact
          // self-ID prefix when this clarifying question is the first AI outbound.
          buyerLocale: dis.locale,
          aiMeta: {
            choices: { of: 'listings', ids: dis.listings.map((l) => l.id) },
          } satisfies SentMeta,
          requiresApproval: dis.autonomyLevel === 'suggest',
        };
      } else {
        let escalateReason: string | undefined;
        if (this.opts.countActiveListings) {
          try {
            const n = await this.opts.countActiveListings();
            if (n === 0) escalateReason = 'no_active_listings';
          } catch {
            /* tagging only — never block the escalate */
          }
        }
        decision = {
          kind: 'escalate',
          ...(escalateReason
            ? { aiMeta: { escalateReason } }
            : {}),
        };
      }
      try { this.opts.onDecision?.(decision); } catch { /* observability only */ }
      return decision;
    }
    // Lane C money-path: a buyer asking to SEE the listing video is handled by a
    // PROPOSAL to the agent, never an auto-send. Runs only when the thread is
    // anchored (ctx resolved a listing) — an unanchored video request falls
    // through to disambiguation/escalation above. Opt-out already won earlier.
    if (detectVideoIntent(ownWords) && (asksForMediaFirst(ownWords) || !detectViewingIntent(ownWords))) {
      const locale: ChatLocale = ctx.conversationLocale ?? ctx.agentMarketLocale ?? 'en';
      const label =
        ctx.listing.neighborhood ?? ctx.listing.addressPublicPart ?? ctx.listing.slug;
      const decision: PolicyDecision = {
        kind: 'propose_video',
        listingId: ctx.listing.id,
        listingLabel: label,
        caption: MEDIA_SEND_STRINGS[chatToCatalogLocale(locale)].videoCaption,
        buyerLocale: locale,
        aiMeta: { mediaIntent: 'video' },
      };
      try { this.opts.onDecision?.(decision); } catch { /* observability only */ }
      return decision;
    }

    if (this.opts.decideViewing && (aboutVisit || !shouldDeferViewingShortCircuit(ownWords))) {
      const viewingLocale: ChatLocale =
        ctx.conversationLocale ?? ctx.agentMarketLocale ?? 'en';
      const viewing = await this.opts.decideViewing({
        userId: ctx.listing.userId,
        buyerJid,
        conversationId: ctx.conversationId,
        listingId: ctx.listing.id,
        text: ownWords,
        locale: viewingLocale,
        wantsToVisit: moved,
      });
      if (viewing?.kind === 'escalate') {
        const decision: PolicyDecision = {
          kind: 'escalate',
          buyerLocale: viewingLocale,
          aiMeta: { escalateReason: viewing.reason ?? 'no_open_slots' },
        };
        try { this.opts.onDecision?.(decision); } catch { /* observability only */ }
        return decision;
      }
      if (viewing) {
        // The viewing short-circuit bypasses handleInbound, so on the first AI
        // outbound it must carry the self-ID + opt-out disclosure itself
        // (AI-audit P0) — otherwise a buyer whose first message is a viewing
        // request gets a reply with no disclosure. redisclose re-IDs long-gap
        // returns, mirroring handleInbound.
        const isFirstContact = !ctx.history.some((h) => h.who === 'ai');
        const replyText =
          isFirstContact || ctx.redisclose
            ? `${formatFirstContactPrefix(ctx.agentName, chatToCatalogLocale(viewingLocale), ctx.aiName, this.opts.llm === null)}\n\n${viewing.text}`
            : viewing.text;
        const decision: PolicyDecision =
          ctx.autonomyLevel === 'suggest'
            ? {
                kind: 'draft',
                text: replyText,
                buyerLocale: viewingLocale,
                aiMeta: viewing.sentMeta,
                listingId: ctx.listing.id,
                settled: viewing.settled,
              }
            : {
                kind: 'answer',
                text: replyText,
                buyerLocale: viewingLocale,
                aiMeta: viewing.sentMeta,
                settled: viewing.settled,
              };
        try { this.opts.onDecision?.(decision); } catch { /* observability only */ }
        return decision;
      }
    }
    const wantsInventory = detectInventoryIntent(ownWords);
    const portfolio =
      wantsInventory && this.opts.loadPortfolio
        ? await this.opts
            .loadPortfolio({
              userId: ctx.listing.userId,
              buyerJid,
              excludeListingId: ctx.listing.id,
              locale: ctx.conversationLocale ?? ctx.agentMarketLocale ?? 'en',
            })
            // A retrieval failure must never break the reply: fall through to
            // today's escalation path rather than dropping the turn.
            .catch(() => null)
        : null;

    const action = await handleInbound({
      agentName: ctx.agentName,
      agentBio: ctx.agentBio,
      listing: ctx.listing,
      history: ctx.history,
      buyerName: ctx.buyerName,
      buyerMessage: text,
      buyerOwnWords: ownWords,
      llm: this.opts.llm,
      escalationLlm: this.opts.escalationLlm,
      confidenceThreshold: this.opts.confidenceThreshold,
      toneSummary: ctx.toneSummary ?? null,
      agentMarketLocale: ctx.agentMarketLocale,
      conversationLocale: ctx.conversationLocale,
      redisclose: ctx.redisclose,
      agentRentalRequirements: ctx.rentalRequirements ?? null,
      focus: ctx.focus ?? null,
      city: ctx.city ?? null,
      specialty: ctx.specialty ?? null,
      agentKnowledge: ctx.agentKnowledge ?? null,
      agentBusinessHours: ctx.agentBusinessHours,
      agentTimezone: ctx.agentTimezone ?? null,
      aiName: ctx.aiName ?? null,
      aiTone: ctx.aiTone ?? null,
      qualificationBlock: renderQualificationBlock(
        mergeQualificationQuestions(
          (ctx.market as MarketCode | null) ?? null,
          ctx.qualificationQuestions ?? null,
        ),
      ),
      portfolio,
      hasVisitAhead,
      timesOffered:
        this.opts.llm === null &&
        ((await this.opts.timesOffered?.(ctx.conversationId, ctx.listing.id).catch(() => false)) ??
          false),
    });
    // The no-model fallback skips the prompt that writes the introduction, so
    // the first message carries the self-ID + opt-out disclosure here.
    if (
      this.opts.llm === null &&
      action.kind === 'answer' &&
      (ctx.redisclose || !ctx.history.some((h) => h.who === 'ai'))
    ) {
      action.text = `${formatFirstContactPrefix(ctx.agentName, chatToCatalogLocale(action.locale), ctx.aiName, true)}\n\n${action.text}`;
    }
    let decision: PolicyDecision;
    if (action.kind === 'answer') {
      const picks = action.suggestedListingIds ?? [];
      const aiMeta = {
        ...action.aiMeta,
        ...(picks.length > 0 ? { suggestedListingIds: picks } : {}),
      };
      if (picks.length > 0 && ctx.autonomyLevel !== 'suggest') {
        decision = {
          kind: 'send_portfolio',
          text: action.text,
          listingIds: picks,
          buyerLocale: action.locale,
          aiMeta: { ...aiMeta, portfolioPicks: picks.length },
        };
      } else {
        decision =
          ctx.autonomyLevel === 'suggest'
            ? { kind: 'draft', text: action.text, buyerLocale: action.locale, aiMeta, listingId: ctx.listing.id }
            : { kind: 'answer', text: action.text, buyerLocale: action.locale, aiMeta };
      }
    } else if (action.kind === 'opt_out') {
      const ackText = getMessages(chatToCatalogLocale(action.locale)).ai.optOutAck;
      decision = { kind: 'opt_out', ackText };
    } else if (action.kind === 'send_photos') {
      decision = {
        kind: 'send_photos',
        count: action.count,
        caption: action.caption,
        buyerLocale: action.locale,
        aiMeta: action.aiMeta,
        listingId: ctx.listing.id,
        requiresApproval: ctx.autonomyLevel === 'suggest',
      };
    } else {
      // escalate: defer only a non-urgent (deferrable) escalation that lands off-hours.
      const now = (this.opts.clock ?? (() => new Date()))();
      const hours = parseBusinessHours(ctx.agentBusinessHours ?? null);
      const offHours = action.deferrable === true && !isWithinBusinessHours(now, hours, ctx.agentTimezone ?? null);
      decision = {
        kind: 'escalate',
        buyerLocale: action.locale,
        aiMeta: action.aiMeta,
        ...(offHours ? { offHoursDeferred: true, deferUntil: nextBusinessHourStart(now, hours, ctx.agentTimezone ?? null).getTime() } : {}),
      };
    }
    try { this.opts.onDecision?.(decision); } catch { /* observability only */ }
    return decision;
  }
}

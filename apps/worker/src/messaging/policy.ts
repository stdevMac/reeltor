import type { NumberedChoices } from '@reeltor/scheduling';

/** The conversation/buyer locale carried alongside an escalate decision. */
export type ChatLocale = 'es' | 'en' | 'pt';

/** What a reply leaves in its `aiMeta` for reading the buyer's answer. */
export type SentMeta = {
  /** What its numbers stand for. */
  choices?: NumberedChoices;
  /** The listings it proposed. */
  suggestedListingIds?: string[];
};

export type PolicyDecision =
  // buyerLocale rides on answer/send_photos so the demo concierge can localize
  // its narration (framing / tip / CTA) to the BUYER's language — not the demo
  // agent's market locale. Optional + ignored by the real engine.
  | {
      kind: 'answer';
      text: string;
      buyerLocale?: ChatLocale;
      aiMeta?: Record<string, unknown>;
      /** Something was done already (a visit booked): never decide it again. */
      settled?: boolean;
    }
  | {
      kind: 'escalate';
      buyerLocale?: ChatLocale;
      aiMeta?: Record<string, unknown>;
      // A2: set when the AI escalated off-hours on a non-urgent (soft-miss)
      // turn. The engine suppresses the immediate agent ping and enqueues the
      // summary for `deferUntil` (epoch ms = next business-hour start).
      offHoursDeferred?: boolean;
      deferUntil?: number;
    }
  // A2: autonomyLevel=suggest — the AI drafted a buyer reply; the engine sends
  // it to the agent for approval instead of to the buyer.
  | {
      kind: 'draft';
      text: string;
      buyerLocale?: ChatLocale;
      aiMeta?: Record<string, unknown>;
      /** Null: it asks which one. */
      listingId?: string | null;
      settled?: boolean;
    }
  | { kind: 'opt_out'; ackText: string }
  | {
      kind: 'send_photos';
      count: number;
      caption: string;
      buyerLocale?: ChatLocale;
      aiMeta?: Record<string, unknown>;
      listingId?: string;
      /** Suggest mode: ask the agent first. */
      requiresApproval?: boolean;
    }
  // Demo-only: send the listing's pre-rendered AI video inline. The real
  // conversation brain never emits this (it has no video capability); only the
  // DemoConversationPolicy does, on a video-intent message. `buyerLocale` picks
  // the right per-language video file; `caption` is the demo framing line.
  | {
      kind: 'send_video';
      caption: string;
      buyerLocale?: ChatLocale;
      aiMeta?: Record<string, unknown>;
    }
  // Lane C: the buyer signalled video-intent on an anchored listing. The REAL
  // brain emits this (NOT send_video) so the engine PROPOSES the listing's
  // ready video to the AGENT (Wave-1 reply-token approval) instead of auto-
  // sending it. `caption` is the buyer-facing line that will ride the video on
  // OK; `listingId`/`listingLabel` build the agent proposal + generate-nudge.
  | {
      kind: 'propose_video';
      listingId: string;
      listingLabel: string;
      caption: string;
      buyerLocale?: ChatLocale;
      aiMeta?: Record<string, unknown>;
    }
  | {
      kind: 'disambiguate';
      text: string;
      aiMeta?: Record<string, unknown>;
      buyerLocale?: ChatLocale;
      /** The thread's own, when it has one. */
      listingId?: string;
      /** Suggest mode: ask the agent first. */
      requiresApproval?: boolean;
    }
  // Portfolio reply: the AI answered an inventory question from the agent's own
  // active listings. `text` is the numbered card message; `listingIds` are the
  // picks (already validated against the candidate set by the handler). The
  // engine sends the text plus up to 3 cover photos as ONE metered reply. This
  // is NOT a Meta interactive carousel: the transport has no interactive/template
  // path, and real estate is prohibited in Meta commerce catalogs anyway.
  | {
      kind: 'send_portfolio';
      text: string;
      listingIds: string[];
      buyerLocale?: ChatLocale;
      aiMeta?: Record<string, unknown>;
    };

export interface EscalationPolicy {
  decide(
    /** `ownWords`: `text` without our description of an attached photo. */
    input: { buyerJid: string; text: string; ownWords?: string },
  ): Promise<PolicyDecision>;
}

/**
 * Pre-AI-handler placeholder: every buyer message escalates straight to the
 * agent's personal channel. Real conversation logic ships in Phase 5 and slots
 * in behind this same interface.
 */
export class AlwaysEscalatePolicy implements EscalationPolicy {
  async decide(): Promise<PolicyDecision> {
    return { kind: 'escalate' };
  }
}

export class ScriptedPolicy implements EscalationPolicy {
  constructor(private readonly script: PolicyDecision[]) {}

  async decide(): Promise<PolicyDecision> {
    return this.script.shift() ?? { kind: 'escalate' };
  }
}

import type { ConversationMode } from './state-machine';

/**
 * One thread, from the moment it is looked up until something is done in it. The
 * same buyer can have a private and a team thread with one agent.
 */
export interface ThreadRef {
  conversationId: string;
  buyerJid: string;
}

export interface QuotedAlert extends ThreadRef {
  /** The message that asked for approval of the draft this one is about. */
  proposalId: string | null;
}

/** Enough for the agent to pick from in one message. */
export const LIST_LIMIT = 10;

export interface ConversationStorage {
  /**
   * This and everything below about one buyer throws once the thread belongs to
   * a teammate, except storing an opt-out.
   */
  getMode(buyerJid: string): Promise<ConversationMode>;
  /** Whoever has the thread. */
  isOptedOut(buyerJid: string): Promise<boolean>;
  /**
   * Sets the conversation mode. When `mode === 'escalated'` the persistence
   * layer ALSO writes a fresh reply token in the same write (R4); any other
   * mode nulls the token in the same write. An opted-out thread only ever
   * leaves that mode for 'taken_over'.
   */
  setMode(buyerJid: string, mode: ConversationMode): Promise<void>;

  // ── Per-thread reply-token routing (WS-4) ─────────────────────────────────
  /** The agent's thread with this code, or null. */
  resolveByToken(token: string): Promise<ThreadRef | null>;
  /** Writes the token onto the buyer's conversation row. */
  setReplyToken(buyerJid: string, token: string): Promise<void>;
  /** Returns the buyer's current reply token, or null. */
  getReplyToken(buyerJid: string): Promise<string | null>;
  /** Nulls the token (called when the thread leaves escalated). */
  clearReplyToken(buyerJid: string): Promise<void>;
  /** The most recent threads in this mode, at most `LIST_LIMIT`. */
  listByMode(mode: ConversationMode): Promise<ThreadRef[]>;
  /** Which thread an escalation_out message is about, from its provider id. */
  resolveByMessageId(waMessageId: string): Promise<QuotedAlert | null>;
  /** Records which escalation_out provider id belongs to which buyer. */
  recordEscalationMessageId(
    buyerJid: string,
    waMessageId: string,
    proposalId: string | null,
  ): Promise<void>;

  // ── A2: pending AI draft awaiting agent approval ───────────────────────────
  setPendingDraft(buyerJid: string, draft: string): Promise<void>;
  getPendingDraft(buyerJid: string): Promise<string | null>;
  /** Take the draft off the thread; false when somebody else already did. */
  claimPendingDraft(buyerJid: string, draft: string): Promise<boolean>;

  // ── Reminders for the agent count from here ───────────────────────────────
  setLastEscalatedAt(buyerJid: string, at: Date): Promise<void>;

  // ── Enriched summary deep-link (WS-7 / ESC-4) ─────────────────────────────
  getConversationId(buyerJid: string): Promise<string | null>;
}

/** One thread per buyer here, so the buyer names it. */
const threadWith = (buyerJid: string): ThreadRef => ({
  conversationId: buyerJid,
  buyerJid,
});

export class InMemoryConversationStorage implements ConversationStorage {
  private modes = new Map<string, ConversationMode>();
  private tokenToJid = new Map<string, string>();
  private jidToToken = new Map<string, string>();
  private alerts = new Map<string, QuotedAlert>();
  private pendingDrafts = new Map<string, string>();

  async getMode(buyerJid: string): Promise<ConversationMode> {
    return this.modes.get(buyerJid) ?? 'auto';
  }

  async isOptedOut(buyerJid: string): Promise<boolean> {
    return this.modes.get(buyerJid) === 'opted_out';
  }

  async setMode(buyerJid: string, mode: ConversationMode): Promise<void> {
    if (this.modes.get(buyerJid) === 'opted_out' && mode !== 'taken_over') return;
    this.modes.set(buyerJid, mode);
    // Leaving escalated frees the token slot. Entering escalated does NOT
    // auto-generate here — the engine calls setReplyToken with the token it
    // also embedded in the summary, so the two stay identical.
    // A2: reply_pending_approval also preserves the token so the agent's OK
    // can still route by token.
    if (mode !== 'escalated' && mode !== 'reply_pending_approval') {
      await this.clearReplyToken(buyerJid);
    }
  }

  async resolveByToken(token: string): Promise<ThreadRef | null> {
    const buyerJid = this.tokenToJid.get(token);
    return buyerJid ? threadWith(buyerJid) : null;
  }

  async setReplyToken(buyerJid: string, token: string): Promise<void> {
    const prev = this.jidToToken.get(buyerJid);
    if (prev) this.tokenToJid.delete(prev);
    this.jidToToken.set(buyerJid, token);
    this.tokenToJid.set(token, buyerJid);
  }

  async getReplyToken(buyerJid: string): Promise<string | null> {
    return this.jidToToken.get(buyerJid) ?? null;
  }

  async clearReplyToken(buyerJid: string): Promise<void> {
    const prev = this.jidToToken.get(buyerJid);
    if (prev) this.tokenToJid.delete(prev);
    this.jidToToken.delete(buyerJid);
  }

  async listByMode(mode: ConversationMode): Promise<ThreadRef[]> {
    return [...this.modes]
      .filter(([, m]) => m === mode)
      .slice(0, LIST_LIMIT)
      .map(([jid]) => threadWith(jid));
  }

  async resolveByMessageId(waMessageId: string): Promise<QuotedAlert | null> {
    return this.alerts.get(waMessageId) ?? null;
  }

  async recordEscalationMessageId(
    buyerJid: string,
    waMessageId: string,
    proposalId: string | null,
  ): Promise<void> {
    this.alerts.set(waMessageId, { ...threadWith(buyerJid), proposalId });
  }

  async setLastEscalatedAt(): Promise<void> {
    // Only the reminder sweep reads it, straight from the database.
  }

  async getConversationId(_buyerJid: string): Promise<string | null> {
    return null;
  }

  async setPendingDraft(buyerJid: string, draft: string): Promise<void> { this.pendingDrafts.set(buyerJid, draft); }
  async getPendingDraft(buyerJid: string): Promise<string | null> { return this.pendingDrafts.get(buyerJid) ?? null; }
  async claimPendingDraft(buyerJid: string, draft: string): Promise<boolean> {
    return this.pendingDrafts.get(buyerJid) === draft && this.pendingDrafts.delete(buyerJid);
  }
}

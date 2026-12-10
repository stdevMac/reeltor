import type { ConversationMode } from './state-machine';

export interface ConversationStorage {
  getMode(buyerJid: string): Promise<ConversationMode>;
  /**
   * Sets the conversation mode. When `mode === 'escalated'` the persistence
   * layer ALSO writes a fresh reply token in the same write (R4); any other
   * mode nulls the token in the same write.
   */
  setMode(buyerJid: string, mode: ConversationMode): Promise<void>;

  // ── Per-thread reply-token routing (WS-4) ─────────────────────────────────
  /** Returns the buyerJid that owns this token, or null. */
  resolveByToken(token: string): Promise<string | null>;
  /** Writes the token onto the buyer's conversation row. */
  setReplyToken(buyerJid: string, token: string): Promise<void>;
  /** Returns the buyer's current reply token, or null. */
  getReplyToken(buyerJid: string): Promise<string | null>;
  /** Nulls the token (called when the thread leaves escalated). */
  clearReplyToken(buyerJid: string): Promise<void>;
  /** Count of conversations currently escalated/awaiting_agent for this user. */
  getActiveEscalatedCount(): Promise<number>;
  /** Resolve a buyerJid from the provider id of an escalation_out message. */
  resolveByMessageId(waMessageId: string): Promise<string | null>;
  /** Records which escalation_out provider id belongs to which buyer. */
  recordEscalationMessageId(buyerJid: string, waMessageId: string): Promise<void>;

  // ── A2: pending AI draft awaiting agent approval ───────────────────────────
  setPendingDraft(buyerJid: string, draft: string): Promise<void>;
  getPendingDraft(buyerJid: string): Promise<string | null>;
  clearPendingDraft(buyerJid: string): Promise<void>;

  // ── Re-escalation dedup (WS-7 / ESC-2) ────────────────────────────────────
  getLastEscalatedAt(buyerJid: string): Promise<Date | null>;
  setLastEscalatedAt(buyerJid: string, at: Date): Promise<void>;

  // ── Enriched summary deep-link (WS-7 / ESC-4) ─────────────────────────────
  getConversationId(buyerJid: string): Promise<string | null>;

  /** @deprecated single-global pointer. Kept only as a single-thread fallback. */
  setLastEscalated(buyerJid: string): Promise<void>;
  /** @deprecated single-global pointer. Kept only as a single-thread fallback. */
  getLastEscalated(): Promise<string | null>;
}

export class InMemoryConversationStorage implements ConversationStorage {
  private modes = new Map<string, ConversationMode>();
  private tokenToJid = new Map<string, string>();
  private jidToToken = new Map<string, string>();
  private msgIdToJid = new Map<string, string>();
  private lastEscalatedAts = new Map<string, Date>();
  private lastEscalated: string | null = null;
  private pendingDrafts = new Map<string, string>();

  async getMode(buyerJid: string): Promise<ConversationMode> {
    return this.modes.get(buyerJid) ?? 'auto';
  }

  async setMode(buyerJid: string, mode: ConversationMode): Promise<void> {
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

  async resolveByToken(token: string): Promise<string | null> {
    return this.tokenToJid.get(token) ?? null;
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

  async getActiveEscalatedCount(): Promise<number> {
    let n = 0;
    for (const m of this.modes.values()) if (m === 'escalated') n++;
    return n;
  }

  async resolveByMessageId(waMessageId: string): Promise<string | null> {
    return this.msgIdToJid.get(waMessageId) ?? null;
  }

  async recordEscalationMessageId(
    buyerJid: string,
    waMessageId: string,
  ): Promise<void> {
    this.msgIdToJid.set(waMessageId, buyerJid);
  }

  async getLastEscalatedAt(buyerJid: string): Promise<Date | null> {
    return this.lastEscalatedAts.get(buyerJid) ?? null;
  }

  async setLastEscalatedAt(buyerJid: string, at: Date): Promise<void> {
    this.lastEscalatedAts.set(buyerJid, at);
  }

  async getConversationId(_buyerJid: string): Promise<string | null> {
    return null;
  }

  async setPendingDraft(buyerJid: string, draft: string): Promise<void> { this.pendingDrafts.set(buyerJid, draft); }
  async getPendingDraft(buyerJid: string): Promise<string | null> { return this.pendingDrafts.get(buyerJid) ?? null; }
  async clearPendingDraft(buyerJid: string): Promise<void> { this.pendingDrafts.delete(buyerJid); }

  async setLastEscalated(buyerJid: string): Promise<void> {
    this.lastEscalated = buyerJid;
  }

  async getLastEscalated(): Promise<string | null> {
    return this.lastEscalated;
  }
}

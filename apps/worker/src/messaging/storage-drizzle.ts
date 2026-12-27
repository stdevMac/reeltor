import { and, count, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  AssignedRecordCollisionError,
  actorRecordPredicate,
  conversations,
  db,
  lockWorkspaceTransition,
  messages,
  resolveWorkspaceScope,
  workspaceOrgId,
} from '@reeltor/db';
import { isTelegramPeerJid } from './transport';
import type { ConversationStorage } from './storage';
import type { ConversationMode } from './state-machine';
import { generateReplyToken } from './reply-token';

const ACTIVE_ESCALATION_MODES = ['escalated', 'awaiting_agent'] as const;
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

function toStateMachineMode(
  raw: (typeof conversations.mode.enumValues)[number],
): ConversationMode {
  // IS-1 (owned by the billing-integrity plan, build step 2, which runs BEFORE
  // this plan and adds the 'web_only' enum value + this mapping): a web_only
  // thread has no state-machine equivalent and must never enter the engine, so
  // it reads as 'paused'. This full-file replacement MUST preserve that branch
  // or it silently reverts the IS-1 invariant. 'awaiting_agent' is the DB alias
  // for runner-internal 'escalated'.
  if (raw === 'web_only') return 'paused';
  return raw === 'awaiting_agent' ? 'escalated' : raw;
}

// WS-1 / IS-2: writes collapse 'escalated' → 'awaiting_agent' (the canonical,
// UI-visible value); reads collapse it back via toStateMachineMode.
function toDbMode(
  mode: ConversationMode,
): (typeof conversations.mode.enumValues)[number] {
  return mode === 'escalated' ? 'awaiting_agent' : mode;
}

const TOKEN_RETRY_ATTEMPTS = 5;

// Drizzle ≥0.44 wraps driver errors in DrizzleQueryError, so the unique-
// constraint name lives on err.cause (PostgresError), not err.message —
// walk the cause chain when sniffing for the collision.
function isReplyTokenCollision(err: unknown): boolean {
  for (let e = err; e instanceof Error; e = e.cause) {
    if (/reply_token_unique/.test(e.message)) return true;
  }
  return false;
}

export class DrizzleConversationStorage implements ConversationStorage {
  constructor(private readonly userId: string) {}

  private async scopePredicate() {
    return actorRecordPredicate(
      await resolveWorkspaceScope(this.userId),
      conversations,
    );
  }

  private async findMutationTarget(
    buyerJid: string,
    tx: Transaction,
  ): Promise<{
    scope: Awaited<ReturnType<typeof resolveWorkspaceScope>>;
    conversationId: string | null;
  }> {
    const scope = await resolveWorkspaceScope(this.userId, tx);
    const [assigned] = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(
        and(
          actorRecordPredicate(scope, conversations),
          eq(conversations.buyerJid, buyerJid),
        ),
      )
      .limit(1);
    if (assigned) return { scope, conversationId: assigned.id };
    if (scope.kind === 'organization') {
      const [sameTeam] = await tx
        .select({ id: conversations.id })
        .from(conversations)
        .where(
          and(
            eq(conversations.orgId, scope.orgId),
            eq(conversations.buyerJid, buyerJid),
          ),
        )
        .limit(1);
      if (sameTeam) {
        throw new AssignedRecordCollisionError('conversation', buyerJid);
      }
    }
    return { scope, conversationId: null };
  }

  async getMode(buyerJid: string): Promise<ConversationMode> {
    const [row] = await db
      .select({ mode: conversations.mode })
      .from(conversations)
      .where(
        and(await this.scopePredicate(), eq(conversations.buyerJid, buyerJid)),
      )
      .limit(1);
    if (!row) return 'auto';
    return toStateMachineMode(row.mode);
  }

  async setMode(buyerJid: string, mode: ConversationMode): Promise<void> {
    const dbMode = toDbMode(mode);
    // R4: entering escalated writes mode AND a fresh token in ONE write;
    // any other mode nulls the token in the same write.
    // A2: reply_pending_approval preserves the existing token so the agent's OK
    // can still route by token — omit replyToken from the write entirely.
    const isEscalating = mode === 'escalated';
    const shouldPreserveToken = mode === 'reply_pending_approval';
    const now = new Date();
    for (let attempt = 0; attempt < TOKEN_RETRY_ATTEMPTS; attempt++) {
      const token = isEscalating ? generateReplyToken() : null;
      try {
        await db.transaction(async (tx) => {
          await lockWorkspaceTransition(tx, this.userId);
          const target = await this.findMutationTarget(buyerJid, tx);
          const tokenField = shouldPreserveToken ? {} : { replyToken: token };
          if (target.conversationId) {
            await tx
              .update(conversations)
              .set({ mode: dbMode, lastMessageAt: now, ...tokenField })
              .where(eq(conversations.id, target.conversationId));
          } else {
            const [created] = await tx
              .insert(conversations)
              .values({
                userId: this.userId,
                orgId: workspaceOrgId(target.scope),
                buyerJid,
                ...(isTelegramPeerJid(buyerJid) ? { channel: 'telegram' } : {}),
                mode: dbMode,
                lastMessageAt: now,
                ...tokenField,
              })
              .onConflictDoNothing({
                target:
                  target.scope.kind === 'personal'
                    ? [conversations.userId, conversations.buyerJid]
                    : [conversations.orgId, conversations.buyerJid],
                where:
                  target.scope.kind === 'personal'
                    ? sql`${conversations.orgId} IS NULL`
                    : sql`${conversations.orgId} IS NOT NULL`,
              })
              .returning({ id: conversations.id });
            if (!created) {
              const winner = await this.findMutationTarget(buyerJid, tx);
              if (!winner.conversationId) {
                throw new Error('conversation upsert returned no row');
              }
              await tx
                .update(conversations)
                .set({ mode: dbMode, lastMessageAt: now, ...tokenField })
                .where(eq(conversations.id, winner.conversationId));
            }
          }
        });
        return;
      } catch (err) {
        // Token collision against conversations_reply_token_unique → retry
        // with a fresh token. Re-throw on the last attempt or non-unique error.
        if (!isReplyTokenCollision(err) || attempt === TOKEN_RETRY_ATTEMPTS - 1)
          throw err;
      }
    }
  }

  async resolveByToken(token: string): Promise<string | null> {
    const [row] = await db
      .select({ buyerJid: conversations.buyerJid })
      .from(conversations)
      .where(
        and(await this.scopePredicate(), eq(conversations.replyToken, token)),
      )
      .limit(1);
    return row?.buyerJid ?? null;
  }

  async setReplyToken(buyerJid: string, token: string): Promise<void> {
    // ESC-3 fail-safe: this is the engine's SECOND token write — setMode
    // ('escalated') already armed mode + its own collision-retried token. The
    // engine passes the exact token it embedded in the agent summary, so a
    // unique-constraint collision against another currently-escalated thread
    // (46,656-token space) can't be resolved by re-rolling here without
    // diverging from the summary. Rather than throw — which would abort the
    // buyer's holding message — we swallow the collision and leave the prior
    // (setMode-written) token in place; the agent's reply still routes via the
    // escalation_out message id / last-escalated fallback. Any non-unique error
    // still propagates.
    try {
      await db
        .update(conversations)
        .set({ replyToken: token })
        .where(
          and(
            await this.scopePredicate(),
            eq(conversations.buyerJid, buyerJid),
          ),
        );
    } catch (err) {
      if (!isReplyTokenCollision(err)) throw err;
    }
  }

  async getReplyToken(buyerJid: string): Promise<string | null> {
    const [row] = await db
      .select({ replyToken: conversations.replyToken })
      .from(conversations)
      .where(
        and(await this.scopePredicate(), eq(conversations.buyerJid, buyerJid)),
      )
      .limit(1);
    return row?.replyToken ?? null;
  }

  async clearReplyToken(buyerJid: string): Promise<void> {
    await db
      .update(conversations)
      .set({ replyToken: null })
      .where(
        and(await this.scopePredicate(), eq(conversations.buyerJid, buyerJid)),
      );
  }

  async setPendingDraft(buyerJid: string, draft: string): Promise<void> {
    await db
      .update(conversations)
      .set({ pendingDraft: draft })
      .where(
        and(await this.scopePredicate(), eq(conversations.buyerJid, buyerJid)),
      );
  }

  async getPendingDraft(buyerJid: string): Promise<string | null> {
    const [row] = await db
      .select({ pendingDraft: conversations.pendingDraft })
      .from(conversations)
      .where(
        and(await this.scopePredicate(), eq(conversations.buyerJid, buyerJid)),
      )
      .limit(1);
    return row?.pendingDraft ?? null;
  }

  async clearPendingDraft(buyerJid: string): Promise<void> {
    await db
      .update(conversations)
      .set({ pendingDraft: null })
      .where(
        and(await this.scopePredicate(), eq(conversations.buyerJid, buyerJid)),
      );
  }

  async getActiveEscalatedCount(): Promise<number> {
    const [row] = await db
      .select({ n: count() })
      .from(conversations)
      .where(
        and(
          await this.scopePredicate(),
          inArray(conversations.mode, [...ACTIVE_ESCALATION_MODES]),
        ),
      );
    return Number(row?.n ?? 0);
  }

  async resolveByMessageId(waMessageId: string): Promise<string | null> {
    const [row] = await db
      .select({ buyerJid: conversations.buyerJid })
      .from(messages)
      .innerJoin(conversations, eq(messages.conversationId, conversations.id))
      .where(
        and(
          await this.scopePredicate(),
          eq(messages.waMessageId, waMessageId),
          eq(messages.direction, 'escalation_out'),
        ),
      )
      .limit(1);
    return row?.buyerJid ?? null;
  }

  async recordEscalationMessageId(): Promise<void> {
    // No-op for the Drizzle store — the escalation_out message row carries the
    // provider id (recorded by the MessageRecorder), and resolveByMessageId
    // queries it directly. Kept to satisfy the interface.
  }

  async getLastEscalatedAt(buyerJid: string): Promise<Date | null> {
    const [row] = await db
      .select({ lastEscalatedAt: conversations.lastEscalatedAt })
      .from(conversations)
      .where(
        and(await this.scopePredicate(), eq(conversations.buyerJid, buyerJid)),
      )
      .limit(1);
    return row?.lastEscalatedAt ?? null;
  }

  async setLastEscalatedAt(buyerJid: string, at: Date): Promise<void> {
    // Upsert: the timestamp must persist even for a buyer that has no
    // conversation row yet (matches InMemory semantics). A bare UPDATE would
    // silently affect zero rows in that case. Personal uniqueness is per user;
    // Team uniqueness is org-wide, but assignment authority is actor-scoped.
    // Select the actor row first and treat another assignee's winner as a
    // collision rather than using ON CONFLICT as mutation permission.
    await db.transaction(async (tx) => {
      await lockWorkspaceTransition(tx, this.userId);
      const target = await this.findMutationTarget(buyerJid, tx);
      if (target.conversationId) {
        await tx
          .update(conversations)
          .set({ lastEscalatedAt: at })
          .where(eq(conversations.id, target.conversationId));
        return;
      }
      const [created] = await tx
        .insert(conversations)
        .values({
          userId: this.userId,
          orgId: workspaceOrgId(target.scope),
          buyerJid,
          ...(isTelegramPeerJid(buyerJid) ? { channel: 'telegram' } : {}),
          lastEscalatedAt: at,
        })
        .onConflictDoNothing({
          target:
            target.scope.kind === 'personal'
              ? [conversations.userId, conversations.buyerJid]
              : [conversations.orgId, conversations.buyerJid],
          where:
            target.scope.kind === 'personal'
              ? sql`${conversations.orgId} IS NULL`
              : sql`${conversations.orgId} IS NOT NULL`,
        })
        .returning({ id: conversations.id });
      if (created) return;
      const winner = await this.findMutationTarget(buyerJid, tx);
      if (!winner.conversationId) {
        throw new Error('conversation upsert returned no row');
      }
      await tx
        .update(conversations)
        .set({ lastEscalatedAt: at })
        .where(eq(conversations.id, winner.conversationId));
    });
  }

  async getConversationId(buyerJid: string): Promise<string | null> {
    const [row] = await db
      .select({ id: conversations.id })
      .from(conversations)
      .where(
        and(await this.scopePredicate(), eq(conversations.buyerJid, buyerJid)),
      )
      .limit(1);
    return row?.id ?? null;
  }

  async setLastEscalated(_buyerJid: string): Promise<void> {
    // @deprecated no-op; getLastEscalated derives from the table directly.
  }

  async getLastEscalated(): Promise<string | null> {
    const [row] = await db
      .select({ buyerJid: conversations.buyerJid })
      .from(conversations)
      .where(
        and(
          await this.scopePredicate(),
          inArray(conversations.mode, [...ACTIVE_ESCALATION_MODES]),
        ),
      )
      .orderBy(desc(conversations.lastMessageAt))
      .limit(1);
    return row?.buyerJid ?? null;
  }
}

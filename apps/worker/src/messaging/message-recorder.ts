import { and, eq, isNull, like, or, sql } from 'drizzle-orm';
import {
  actorRecordPredicate,
  attachAdReferral,
  conversations,
  db,
  leads,
  listings,
  lockWorkspaceTransition,
  mergeConversations,
  mergeLeads,
  messages,
  pickConversationMergeSurvivor,
  resolveWorkspaceScope,
  workspaceOrgId,
  type AdReferral,
} from '@reeltor/db';
import { isTelegramPeerJid } from './transport';
import { extractWebSessionRefFromText } from './listing-anchor';

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type RecordedOutboundDirection =
  | 'out'
  | 'escalation_out'
  | 'agent_reply_in';

export interface OutboundConversationTarget {
  conversationId: string;
  userId: string;
  orgId: string | null;
  buyerJid: string;
}

export interface RecordedScopedOutbound {
  messageId: string;
  userId: string;
  orgId: string | null;
}

/** First-touch commands must stay on their queued conversation even if the
 * actor changes active workspace during the human-cadence jitter. */
export interface FirstTouchMessageRecorder {
  loadOutboundConversation(
    conversationId: string,
    buyerJid: string,
  ): Promise<OutboundConversationTarget | null>;
  recordOutboundInConversation(
    conversationId: string,
    buyerJid: string,
    text: string,
    direction: RecordedOutboundDirection,
    aiMeta?: Record<string, unknown> | null,
    deliveryKey?: string | null,
  ): Promise<RecordedScopedOutbound | null>;
}

/**
 * Persists buyer-thread messages to the DB so that the lead bank, the inbox
 * UI, and the AI history loader (`DrizzleConversationLookup`) all see the
 * same transcript.
 *
 * Implementations also ensure the underlying conversations row exists on
 * first inbound so a brand-new WhatsApp number creates a conversation row
 * automatically (no separate "create conversation" step needed).
 */
export interface MessageRecorder {
  /**
   * Persist an inbound buyer message. Returns `true` if a new row was written,
   * `false` if this was a duplicate (same conversation + provider message id)
   * and therefore skipped — the caller uses that to drop redelivered messages
   * without re-replying (AI-1). When no `waMessageId` is supplied there is no
   * dedup and the result is always `true`.
   *
   * R1: `meta` carries the resolved listing anchor (KB-1) and the buyer
   * identity (IS-7). All three are written to the conversations row
   * first-time-only — `resolvedListingId`/`buyerName`/`buyerLocale` never
   * overwrite an already-set value. A `null`/absent field is a no-op.
   *
   * `media` and `aiMeta` are persisted as-is on the messages row (jsonb).
   */
  recordInbound(
    buyerJid: string,
    text: string,
    waMessageId?: string | null,
    meta?: {
      resolvedListingId?: string | null;
      buyerName?: string | null;
      buyerLocale?: string | null;
      media?: Record<string, unknown> | null;
      aiMeta?: Record<string, unknown> | null;
      adReferral?: AdReferral | null;
      businessScopedUserId?: string | null;
      parentBusinessScopedUserId?: string | null;
      username?: string | null;
    },
  ): Promise<boolean>;
  /**
   * Persist an outbound message. Returns the inserted row id (uuid) so callers
   * can key downstream effects (BILL-1: a message-credit spend) on it. Returns
   * null only if the insert yielded no row.
   *
   * `aiMeta` is written verbatim to the messages.ai_meta column. AI-generated
   * replies pass `{ source: 'ai_assist' }` so the inbox classifier can
   * distinguish AI outbound from human-agent outbound (aiMeta null).
   */
  recordOutbound(
    buyerJid: string,
    text: string,
    direction: RecordedOutboundDirection,
    aiMeta?: Record<string, unknown> | null,
  ): Promise<string | null>;
  /**
   * D4 (AI disclosure): true when this thread already received at least one
   * AI-authored outbound (direction='out' AND aiMeta.source='ai_assist').
   * Used to decide whether the next automated outbound must carry the AI
   * identification lines.
   */
  hasPriorAiOutbound(buyerJid: string): Promise<boolean>;
  /**
   * Mark an already-inserted outbound row as not-delivered
   * (jsonb aiMeta.delivery='failed'). Used when an agent_reply the web route
   * optimistically inserted could not actually be sent by the transport, so the
   * inbox shows "Not delivered" instead of a sent-looking message. Idempotent.
   * Optional `errorCode` (e.g. `outside_window`) is merged so the inbox can
   * distinguish Meta 131047 from a generic transport failure.
   *
   * Optional on the interface so the many lightweight test fakes don't all have
   * to implement it; the concrete DrizzleMessageRecorder always provides it, and
   * it's the only recorder wired into the outbound bridge's markFailed hook.
   */
  markOutboundFailed?(messageId: string, errorCode?: string): Promise<void>;
  /**
   * After a free-form OutsideWindow failure, an approved re-engage template
   * was accepted. Clear the failed stamp on the same row so the inbox does
   * not keep showing "not delivered".
   */
  markOutboundRecoveredViaTemplate?(messageId: string): Promise<void>;
}

export class DrizzleMessageRecorder implements MessageRecorder {
  constructor(private readonly userId: string) {}

  private async conversationScopePredicate() {
    return actorRecordPredicate(
      await resolveWorkspaceScope(this.userId),
      conversations,
    );
  }

  async recordInbound(
    buyerJid: string,
    text: string,
    waMessageId: string | null = null,
    meta?: {
      resolvedListingId?: string | null;
      buyerName?: string | null;
      buyerLocale?: string | null;
      media?: Record<string, unknown> | null;
      aiMeta?: Record<string, unknown> | null;
      adReferral?: AdReferral | null;
      businessScopedUserId?: string | null;
      parentBusinessScopedUserId?: string | null;
      username?: string | null;
    },
  ): Promise<boolean> {
    const conversationId = await this.ensureConversation(
      buyerJid,
      meta?.resolvedListingId ?? null,
      text,
      {
        businessScopedUserId: meta?.businessScopedUserId,
        parentBusinessScopedUserId: meta?.parentBusinessScopedUserId,
        username: meta?.username,
      },
    );
    // CTWA: stamp the ad that produced this thread. First ad wins; the write
    // is a no-op on repeat delivery. Best-effort, never blocks the reply.
    if (meta?.adReferral) {
      void attachAdReferral(conversationId, meta.adReferral).catch((err) =>
        console.warn('[message-recorder] ad referral attach failed', err),
      );
    }
    // AI-1: idempotent insert. The partial unique index
    // (conversation_id, wa_message_id) WHERE wa_message_id IS NOT NULL makes a
    // redelivered WhatsApp message a no-op. `.returning()` yields [] on conflict
    // so we can tell the engine to skip re-processing. NULL ids never conflict.
    const inserted = await db
      .insert(messages)
      .values({
        conversationId,
        direction: 'in',
        senderJid: buyerJid,
        bodyText: text,
        waMessageId,
        media: meta?.media ?? null,
        aiMeta: meta?.aiMeta ?? null,
      })
      .onConflictDoNothing({
        target: [messages.conversationId, messages.waMessageId],
        // The partial-index predicate must be supplied so Postgres matches the
        // partial unique index (...) WHERE wa_message_id IS NOT NULL. Inserts
        // with a NULL id simply never conflict.
        where: sql`${messages.waMessageId} IS NOT NULL`,
      })
      .returning({ id: messages.id });

    // IS-7: stamp the buyer identity first-time-only. The `isNull` guard means
    // a manually corrected name is never clobbered by Baileys pushName, and a
    // concurrent first-inbound race is harmless (only one UPDATE matches).
    if (meta?.buyerName != null) {
      await db
        .update(conversations)
        .set({ buyerName: meta.buyerName })
        .where(
          and(
            eq(conversations.id, conversationId),
            isNull(conversations.buyerName),
          ),
        );
    }
    if (meta?.buyerLocale != null) {
      await db
        .update(conversations)
        .set({ buyerLocale: meta.buyerLocale })
        .where(
          and(
            eq(conversations.id, conversationId),
            isNull(conversations.buyerLocale),
          ),
        );
    }

    // Keep lead CRM rows re-keyable on identity_changed (same BSUID as the thread).
    const leadBsuid = meta?.businessScopedUserId?.trim();
    if (leadBsuid || meta?.username) {
      const leadScope = actorRecordPredicate(
        await resolveWorkspaceScope(this.userId),
        leads,
      );
      await db
        .update(leads)
        .set({
          ...(leadBsuid
            ? {
                buyerBsuid: leadBsuid,
                buyerParentBsuid: meta?.parentBusinessScopedUserId ?? null,
              }
            : {}),
          ...(meta?.username ? { buyerWaUsername: meta.username } : {}),
        })
        .where(
          and(
            leadScope,
            eq(leads.buyerJid, buyerJid),
            leadBsuid
              ? sql`(${leads.buyerBsuid} IS NULL OR ${leads.buyerBsuid} = ${leadBsuid})`
              : sql`true`,
          ),
        );
    }

    return inserted.length > 0;
  }

  async recordOutbound(
    buyerJid: string,
    text: string,
    direction: RecordedOutboundDirection,
    aiMeta?: Record<string, unknown> | null,
  ): Promise<string | null> {
    const conversationId = await this.ensureConversation(buyerJid);
    const [row] = await db
      .insert(messages)
      .values({
        conversationId,
        direction,
        senderJid: null,
        bodyText: text,
        aiMeta: aiMeta ?? null,
      })
      .returning({ id: messages.id });
    return row?.id ?? null;
  }

  async loadOutboundConversation(
    conversationId: string,
    buyerJid: string,
  ): Promise<OutboundConversationTarget | null> {
    const [target] = await db
      .select({
        conversationId: conversations.id,
        userId: conversations.userId,
        orgId: conversations.orgId,
        buyerJid: conversations.buyerJid,
      })
      .from(conversations)
      .where(
        and(
          eq(conversations.id, conversationId),
          eq(conversations.buyerJid, buyerJid),
        ),
      )
      .limit(1);
    return target ?? null;
  }

  async recordOutboundInConversation(
    conversationId: string,
    buyerJid: string,
    text: string,
    direction: RecordedOutboundDirection,
    aiMeta?: Record<string, unknown> | null,
    deliveryKey: string | null = null,
  ): Promise<RecordedScopedOutbound | null> {
    return db.transaction(async (tx) => {
      // Serialize with Team reassignment and return the assignee from the same
      // row snapshot that receives the message. No active-workspace lookup.
      const [target] = await tx
        .select({ userId: conversations.userId, orgId: conversations.orgId })
        .from(conversations)
        .where(
          and(
            eq(conversations.id, conversationId),
            eq(conversations.buyerJid, buyerJid),
          ),
        )
        .for('update')
        .limit(1);
      if (!target) return null;
      const [row] = await tx
        .insert(messages)
        .values({
          conversationId,
          direction,
          senderJid: null,
          bodyText: text,
          waMessageId: deliveryKey,
          aiMeta: aiMeta ?? null,
        })
        .onConflictDoNothing({
          target: [messages.conversationId, messages.waMessageId],
          where: sql`${messages.waMessageId} IS NOT NULL`,
        })
        .returning({ id: messages.id });
      return row
        ? { messageId: row.id, userId: target.userId, orgId: target.orgId }
        : null;
    });
  }

  async markOutboundFailed(
    messageId: string,
    errorCode?: string,
  ): Promise<void> {
    // jsonb merge (|| ) so any existing aiMeta keys are preserved; agent_reply
    // rows start with aiMeta=null, which COALESCE turns into an empty object.
    const patch: Record<string, unknown> = {
      delivery: 'failed',
      deliveryState: 'failed',
    };
    if (errorCode) patch.errorCode = errorCode.slice(0, 255);
    await db
      .update(messages)
      .set({
        aiMeta: sql`COALESCE(${messages.aiMeta}, '{}'::jsonb) || ${JSON.stringify(
          patch,
        )}::jsonb`,
      })
      .where(eq(messages.id, messageId));
  }

  async markOutboundRecoveredViaTemplate(messageId: string): Promise<void> {
    await db
      .update(messages)
      .set({
        aiMeta: sql`(COALESCE(${messages.aiMeta}, '{}'::jsonb) || ${JSON.stringify(
          {
            delivery: 'accepted',
            deliveryState: 'accepted',
            via: 'reengage_template',
          },
        )}::jsonb) - 'errorCode'`,
      })
      .where(eq(messages.id, messageId));
  }

  async hasPriorAiOutbound(buyerJid: string): Promise<boolean> {
    const conversationId = await this.findConversationId(buyerJid);
    if (!conversationId) return false;
    const [row] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, conversationId),
          eq(messages.direction, 'out'),
          sql`${messages.aiMeta}->>'source' = 'ai_assist'`,
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  private async findConversationId(buyerJid: string): Promise<string | null> {
    const [existing] = await db
      .select({ id: conversations.id })
      .from(conversations)
      .where(
        and(
          await this.conversationScopePredicate(),
          eq(conversations.buyerJid, buyerJid),
        ),
      )
      .limit(1);
    return existing?.id ?? null;
  }

  private async ensureConversation(
    buyerJid: string,
    listingId: string | null = null,
    inboundText: string | null = null,
    identity?: {
      businessScopedUserId?: string | null;
      parentBusinessScopedUserId?: string | null;
      username?: string | null;
    },
  ): Promise<string> {
    return db.transaction(async (tx) => {
      await lockWorkspaceTransition(tx, this.userId);
      const scope = await resolveWorkspaceScope(this.userId, tx);
      let orgId = workspaceOrgId(scope);
      if (listingId) {
        const [listing] = await tx
          .select({ userId: listings.userId, orgId: listings.orgId })
          .from(listings)
          .where(eq(listings.id, listingId))
          .limit(1);
        if (!listing || listing.userId !== this.userId) {
          throw new Error('listing not found for conversation');
        }
        orgId = listing.orgId;
      }
      const identityPred =
        orgId === null
          ? and(
              eq(conversations.userId, this.userId),
              sql`${conversations.orgId} IS NULL`,
            )
          : and(
              eq(conversations.userId, this.userId),
              eq(conversations.orgId, orgId),
            );

      const bsuid = identity?.businessScopedUserId?.trim() || null;
      let existing:
        | { id: string; listingId: string | null; buyerJid: string }
        | undefined;

      if (bsuid) {
        const [byBsuid] = await tx
          .select({
            id: conversations.id,
            listingId: conversations.listingId,
            buyerJid: conversations.buyerJid,
          })
          .from(conversations)
          .where(and(identityPred, eq(conversations.buyerBsuid, bsuid)))
          .limit(1);
        existing = byBsuid;
      }
      if (!existing) {
        const [byJid] = await tx
          .select({
            id: conversations.id,
            listingId: conversations.listingId,
            buyerJid: conversations.buyerJid,
          })
          .from(conversations)
          .where(and(identityPred, eq(conversations.buyerJid, buyerJid)))
          .limit(1);
        existing = byJid;
      }

      const now = new Date();
      const identityStamp = {
        ...(bsuid
          ? {
              buyerBsuid: bsuid,
              buyerParentBsuid: identity?.parentBusinessScopedUserId ?? null,
            }
          : {}),
        ...(identity?.username
          ? { buyerWaUsername: identity.username }
          : {}),
      };

      if (existing) {
        // KB-1: anchor first-time-only — set listingId only when the row is still
        // unanchored and we now have one. Never overwrite an existing anchor.
        const set: {
          lastMessageAt: Date;
          listingId?: string;
          buyerJid?: string;
          buyerBsuid?: string;
          buyerParentBsuid?: string | null;
          buyerWaUsername?: string;
        } = {
          lastMessageAt: now,
          ...identityStamp,
        };
        if (listingId !== null && existing.listingId === null) {
          set.listingId = listingId;
        }
        let conversationId = existing.id;
        // Upgrade a BSUID-only thread to a phone JID when Meta starts sharing it.
        // If a phone-keyed thread already exists, merge into it instead of
        // failing the unique (user|org, buyer_jid) constraint.
        if (
          buyerJid.endsWith('@s.whatsapp.net') &&
          existing.buyerJid.endsWith('@bsuid.kapso')
        ) {
          const [phoneTaken] = await tx
            .select({
              id: conversations.id,
              buyerJid: conversations.buyerJid,
              createdAt: conversations.createdAt,
            })
            .from(conversations)
            .where(
              and(
                identityPred,
                eq(conversations.buyerJid, buyerJid),
                sql`${conversations.id} <> ${existing.id}`,
              ),
            )
            .limit(1);
          if (phoneTaken) {
            const [bsuidRow] = await tx
              .select({
                id: conversations.id,
                buyerJid: conversations.buyerJid,
                createdAt: conversations.createdAt,
              })
              .from(conversations)
              .where(eq(conversations.id, existing.id))
              .limit(1);
            if (bsuidRow) {
              const pick = pickConversationMergeSurvivor(phoneTaken, bsuidRow);
              await mergeConversations({
                survivorId: pick.survivorId,
                mergedId: pick.mergedId,
                actorUserId: this.userId,
                identity: {
                  buyerJid,
                  ...identityStamp,
                },
                executor: tx,
              });
              conversationId = pick.survivorId;
              const postMerge: {
                lastMessageAt: Date;
                listingId?: string;
              } = { lastMessageAt: now };
              if (listingId !== null) {
                const [surv] = await tx
                  .select({ listingId: conversations.listingId })
                  .from(conversations)
                  .where(eq(conversations.id, pick.survivorId))
                  .limit(1);
                if (surv && surv.listingId === null) {
                  postMerge.listingId = listingId;
                }
              }
              await tx
                .update(conversations)
                .set(postMerge)
                .where(eq(conversations.id, pick.survivorId));
              // Fold any promoted web transcript into the WA survivor so the
              // buyer doesn't get a split history when they already had a
              // BSUID/phone thread before messaging from WhatsApp.
              await this.mergeWebChatIntoExisting(
                tx,
                orgId,
                buyerJid,
                conversationId,
                listingId,
                now,
                inboundText,
              );
              return conversationId;
            }
          }
          set.buyerJid = buyerJid;
        }
        await tx
          .update(conversations)
          .set(set)
          .where(eq(conversations.id, conversationId));

        // Fold web history in BEFORE re-keying leads. Phone-lead rekey would
        // retarget the promoted web lead onto this WA thread and hide the
        // still-separate `web:` conversation from mergeWebChatIntoExisting.
        await this.mergeWebChatIntoExisting(
          tx,
          orgId,
          buyerJid,
          conversationId,
          listingId,
          now,
          inboundText,
        );

        // When we upgraded BSUID → phone on this same thread (no merge), also
        // re-key / merge the CRM lead that still sits on the old @bsuid.kapso
        // JID so lead-extractor doesn't mint a duplicate phone lead.
        if (
          buyerJid.endsWith('@s.whatsapp.net') &&
          existing.buyerJid.endsWith('@bsuid.kapso') &&
          set.buyerJid === buyerJid
        ) {
          await this.rekeyLeadAfterPhoneUpgrade(tx, {
            orgId,
            previousBuyerJid: existing.buyerJid,
            phoneJid: buyerJid,
            conversationId,
            buyerBsuid: bsuid,
            buyerParentBsuid: identity?.parentBusinessScopedUserId ?? null,
            buyerWaUsername: identity?.username ?? null,
          });
        }

        return conversationId;
      }
      // Web→WhatsApp handoff: before minting a fresh thread, check whether this
      // phone belongs to a buyer who identified themselves in the public web
      // chat. If so, ADOPT their web conversation (re-key it to the phone JID)
      // so the WhatsApp AI sees the full web transcript — including any question
      // it already promised the agent would answer — instead of starting blind
      // and making the buyer repeat themselves.
      const adopted = await this.adoptWebChatConversation(
        tx,
        orgId,
        buyerJid,
        listingId,
        now,
        inboundText,
      );
      if (adopted) {
        if (Object.keys(identityStamp).length > 0) {
          await tx
            .update(conversations)
            .set(identityStamp)
            .where(eq(conversations.id, adopted));
        }
        return adopted;
      }

      const [created] = await tx
        .insert(conversations)
        .values({
          userId: this.userId,
          orgId,
          buyerJid,
          ...(isTelegramPeerJid(buyerJid) ? { channel: 'telegram' } : {}),
          listingId,
          mode: 'auto',
          lastMessageAt: now,
          ...identityStamp,
        })
        // Race-safe against conversations_user_buyer_unique: a concurrent inbound
        // for the same buyer no-ops here; we re-select the winning row below.
        .onConflictDoNothing({
          target:
            orgId === null
              ? [conversations.userId, conversations.buyerJid]
              : [conversations.orgId, conversations.buyerJid],
          where:
            orgId === null
              ? sql`${conversations.orgId} IS NULL`
              : sql`${conversations.orgId} IS NOT NULL`,
        })
        .returning({ id: conversations.id });
      if (created) return created.id;
      const [winner] = await tx
        .select({ id: conversations.id })
        .from(conversations)
        .where(and(identityPred, eq(conversations.buyerJid, buyerJid)))
        .limit(1);
      if (!winner) throw new Error('failed to create conversation');
      if (Object.keys(identityStamp).length > 0) {
        await tx
          .update(conversations)
          .set(identityStamp)
          .where(eq(conversations.id, winner.id));
      }
      return winner.id;
    });
  }

  /**
   * After upgrading a BSUID-only conversation to a phone JID (no dual-thread
   * merge), keep the CRM lead aligned. Prefer merging into an existing phone
   * lead (web-chat promotion) over leaving a orphan `@bsuid.kapso` row that
   * later inbound stamps miss.
   */
  private async rekeyLeadAfterPhoneUpgrade(
    tx: Transaction,
    args: {
      orgId: string | null;
      previousBuyerJid: string;
      phoneJid: string;
      conversationId: string;
      buyerBsuid: string | null;
      buyerParentBsuid: string | null;
      buyerWaUsername: string | null;
    },
  ): Promise<void> {
    const leadIdentity =
      args.orgId === null
        ? and(eq(leads.userId, this.userId), sql`${leads.orgId} IS NULL`)
        : and(eq(leads.userId, this.userId), eq(leads.orgId, args.orgId));

    const [bsuidLead] = await tx
      .select({ id: leads.id })
      .from(leads)
      .where(
        and(
          leadIdentity,
          sql`${leads.mergedIntoLeadId} IS NULL`,
          args.buyerBsuid
            ? or(
                eq(leads.buyerJid, args.previousBuyerJid),
                eq(leads.buyerBsuid, args.buyerBsuid),
              )
            : eq(leads.buyerJid, args.previousBuyerJid),
        ),
      )
      .limit(1);
    if (!bsuidLead) return;

    const [phoneLead] = await tx
      .select({ id: leads.id })
      .from(leads)
      .where(
        and(
          leadIdentity,
          eq(leads.buyerJid, args.phoneJid),
          sql`${leads.id} <> ${bsuidLead.id}`,
          sql`${leads.mergedIntoLeadId} IS NULL`,
        ),
      )
      .limit(1);

    if (phoneLead) {
      await mergeLeads({
        survivorId: phoneLead.id,
        mergedId: bsuidLead.id,
        actorUserId: this.userId,
        executor: tx,
      });
      await tx
        .update(leads)
        .set({ buyerBsuid: null, buyerParentBsuid: null })
        .where(eq(leads.id, bsuidLead.id));
      await tx
        .update(leads)
        .set({
          conversationId: args.conversationId,
          buyerJid: args.phoneJid,
          ...(args.buyerBsuid
            ? {
                buyerBsuid: args.buyerBsuid,
                buyerParentBsuid: args.buyerParentBsuid,
              }
            : {}),
          ...(args.buyerWaUsername
            ? { buyerWaUsername: args.buyerWaUsername }
            : {}),
        })
        .where(eq(leads.id, phoneLead.id));
      return;
    }

    await tx
      .update(leads)
      .set({
        conversationId: args.conversationId,
        buyerJid: args.phoneJid,
        ...(args.buyerBsuid
          ? {
              buyerBsuid: args.buyerBsuid,
              buyerParentBsuid: args.buyerParentBsuid,
            }
          : {}),
        ...(args.buyerWaUsername
          ? { buyerWaUsername: args.buyerWaUsername }
          : {}),
      })
      .where(eq(leads.id, bsuidLead.id));
  }

  /**
   * When a WhatsApp (phone/BSUID) thread already exists, still fold in a
   * promoted or session-linked web chat so history isn't split across channels.
   * WA is always the survivor; web is merged away (never re-key web→phone when
   * the phone/BSUID slot is taken — that unique-constraint fails).
   */
  private async mergeWebChatIntoExisting(
    tx: Transaction,
    orgId: string | null,
    buyerJid: string,
    waConversationId: string,
    listingId: string | null,
    now: Date,
    inboundText: string | null = null,
  ): Promise<void> {
    if (
      !buyerJid.endsWith('@s.whatsapp.net') &&
      !buyerJid.endsWith('@bsuid.kapso')
    ) {
      return;
    }
    const web =
      (await this.webConversationFromLead(tx, orgId, buyerJid)) ??
      (await this.webConversationFromSessionRef(tx, orgId, inboundText));
    if (
      !web ||
      web.id === waConversationId ||
      !web.buyerJid.startsWith('web:') ||
      web.mode === 'opted_out'
    ) {
      return;
    }

    await mergeConversations({
      survivorId: waConversationId,
      mergedId: web.id,
      actorUserId: this.userId,
      identity: { buyerJid },
      executor: tx,
    });

    const patch: {
      lastMessageAt: Date;
      pendingContact: boolean;
      listingId?: string;
    } = {
      lastMessageAt: now,
      pendingContact: false,
    };
    if (listingId !== null) {
      const [surv] = await tx
        .select({ listingId: conversations.listingId })
        .from(conversations)
        .where(eq(conversations.id, waConversationId))
        .limit(1);
      if (surv && surv.listingId === null) {
        patch.listingId = listingId;
      }
    }
    await tx
      .update(conversations)
      .set(patch)
      .where(eq(conversations.id, waConversationId));
  }

  /**
   * The web-chat contact capture (promoteWebChatConversation) stores the
   * buyer's phone JID on the lead row, pointing at their `web:<sessionId>`
   * conversation. When that buyer first messages on WhatsApp, re-key the web
   * conversation to the phone JID and flip the channel. The web widget's
   * session lookup misses afterwards (it would mint a fresh anonymous thread),
   * which is the accepted cost — the buyer has moved channels.
   *
   * Returns the adopted conversation id, or null when there is nothing to
   * adopt (no lead, lead without conversation, already-adopted/non-web thread,
   * or an opted-out buyer — opt-out must never be undone by a channel switch).
   */
  private async adoptWebChatConversation(
    tx: Transaction,
    orgId: string | null,
    buyerJid: string,
    listingId: string | null,
    now: Date,
    inboundText: string | null = null,
  ): Promise<string | null> {
    const conv =
      (await this.webConversationFromLead(tx, orgId, buyerJid)) ??
      (await this.webConversationFromSessionRef(tx, orgId, inboundText));
    if (
      !conv ||
      !conv.buyerJid.startsWith('web:') ||
      conv.mode === 'opted_out'
    ) {
      return null;
    }

    const set: {
      buyerJid: string;
      channel: string;
      pendingContact: boolean;
      lastMessageAt: Date;
      listingId?: string;
    } = {
      buyerJid,
      channel: 'whatsapp',
      pendingContact: false,
      lastMessageAt: now,
    };
    if (listingId !== null && conv.listingId === null)
      set.listingId = listingId;
    // The old-jid guard makes a concurrent double-adoption a no-op: whichever
    // call re-keys first wins, the loser's update matches zero rows, and both
    // return the same (correct) conversation id.
    await tx
      .update(conversations)
      .set(set)
      .where(
        and(
          eq(conversations.id, conv.id),
          eq(conversations.buyerJid, conv.buyerJid),
        ),
      );
    return conv.id;
  }

  private async webConversationFromLead(
    tx: Transaction,
    orgId: string | null,
    buyerJid: string,
  ): Promise<AdoptableConversation | null> {
    const identity =
      orgId === null
        ? and(eq(leads.userId, this.userId), sql`${leads.orgId} IS NULL`)
        : and(eq(leads.userId, this.userId), eq(leads.orgId, orgId));
    const [lead] = await tx
      .select({ conversationId: leads.conversationId })
      .from(leads)
      .where(and(identity, eq(leads.buyerJid, buyerJid)))
      .limit(1);
    if (!lead?.conversationId) return null;
    const [conv] = await tx
      .select({
        id: conversations.id,
        buyerJid: conversations.buyerJid,
        listingId: conversations.listingId,
        mode: conversations.mode,
      })
      .from(conversations)
      .where(eq(conversations.id, lead.conversationId))
      .limit(1);
    return conv ?? null;
  }

  /**
   * Fallback for buyers who jumped to WhatsApp WITHOUT leaving their phone in
   * the chat (no lead row): the widget's "Continue on WhatsApp" prefill embeds
   * `[~<sessionId-prefix>]`, and the buyer's web conversation is keyed
   * `web:<sessionId>` — a prefix match recovers it. The token is a bearer
   * value from the buyer's own localStorage, so presenting it proves they own
   * the (anonymous) session it names.
   */
  private async webConversationFromSessionRef(
    tx: Transaction,
    orgId: string | null,
    inboundText: string | null,
  ): Promise<AdoptableConversation | null> {
    if (!inboundText) return null;
    const ref = extractWebSessionRefFromText(inboundText);
    if (!ref) return null;
    const identity =
      orgId === null
        ? and(
            eq(conversations.userId, this.userId),
            sql`${conversations.orgId} IS NULL`,
          )
        : and(
            eq(conversations.userId, this.userId),
            eq(conversations.orgId, orgId),
          );
    const [conv] = await tx
      .select({
        id: conversations.id,
        buyerJid: conversations.buyerJid,
        listingId: conversations.listingId,
        mode: conversations.mode,
      })
      .from(conversations)
      .where(
        and(
          identity,
          // ref chars are [a-z0-9-] by the extractor's regex — no LIKE
          // metacharacters can reach the pattern.
          like(conversations.buyerJid, `web:${ref}%`),
        ),
      )
      .limit(1);
    return conv ?? null;
  }
}

interface AdoptableConversation {
  id: string;
  buyerJid: string;
  listingId: string | null;
  mode: string;
}

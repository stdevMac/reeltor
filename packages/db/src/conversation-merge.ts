/**
 * Merge two conversations that represent the same buyer under different
 * Kapso identities (phone JID vs `@bsuid.kapso`). Prefer the phone-keyed
 * thread as survivor; remap children; delete the loser. See
 * docs/superpowers/specs/2026-09-08-bsuid-phone-conversation-merge.md.
 */
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from './client';
import { followMergedLead, mergeLeads } from './lead-merge';
import {
  conversationReads,
  conversations,
  leads,
  messages,
  viewingFlowSessions,
  viewings,
  type Conversation,
  type Lead,
} from './schema';
import { lockBuyers } from './workspace-scope';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type ConversationMergeCandidate = Pick<
  Conversation,
  'id' | 'buyerJid' | 'createdAt'
>;

export function isPhoneBuyerJid(buyerJid: string): boolean {
  return buyerJid.endsWith('@s.whatsapp.net');
}

export function isBsuidBuyerJid(buyerJid: string): boolean {
  return buyerJid.endsWith('@bsuid.kapso');
}

/**
 * Deterministic survivor for a phone ↔ BSUID pair.
 * Phone wins; else oldest createdAt, then smaller id.
 */
export function pickConversationMergeSurvivor(
  a: ConversationMergeCandidate,
  b: ConversationMergeCandidate,
): { survivorId: string; mergedId: string } {
  if (a.id === b.id) {
    return { survivorId: a.id, mergedId: a.id };
  }
  const aPhone = isPhoneBuyerJid(a.buyerJid);
  const bPhone = isPhoneBuyerJid(b.buyerJid);
  if (aPhone !== bPhone) {
    return aPhone
      ? { survivorId: a.id, mergedId: b.id }
      : { survivorId: b.id, mergedId: a.id };
  }
  const aTime = a.createdAt.getTime();
  const bTime = b.createdAt.getTime();
  if (aTime !== bTime) {
    return aTime < bTime
      ? { survivorId: a.id, mergedId: b.id }
      : { survivorId: b.id, mergedId: a.id };
  }
  return a.id < b.id
    ? { survivorId: a.id, mergedId: b.id }
    : { survivorId: b.id, mergedId: a.id };
}

export type MergeConversationsResult =
  | { status: 'merged'; survivorId: string; mergedId: string }
  | { status: 'noop'; survivorId: string; reason: 'same_id' | 'already_gone' };

/**
 * Transactional conversation merge. Caller may pass `executor` to nest inside
 * an outer transaction (identity_changed / ensureConversation).
 */
export async function mergeConversations(input: {
  survivorId: string;
  mergedId: string;
  actorUserId: string;
  /** Optional identity stamp applied to the survivor after the loser is gone. */
  identity?: {
    buyerJid?: string;
    buyerBsuid?: string | null;
    buyerParentBsuid?: string | null;
    buyerWaUsername?: string | null;
    buyerName?: string | null;
  };
  executor?: Tx;
}): Promise<MergeConversationsResult> {
  if (input.survivorId === input.mergedId) {
    return { status: 'noop', survivorId: input.survivorId, reason: 'same_id' };
  }

  const run = async (tx: Tx): Promise<MergeConversationsResult> => {
    const [owner] = await tx
      .select({ orgId: conversations.orgId, userId: conversations.userId })
      .from(conversations)
      .where(eq(conversations.id, input.survivorId));
    if (owner) await lockBuyers(tx, owner);
    const rows = await tx
      .select()
      .from(conversations)
      .where(inArray(conversations.id, [input.survivorId, input.mergedId]))
      .orderBy(conversations.id)
      .for('update');

    const survivor = rows.find((r) => r.id === input.survivorId);
    const merged = rows.find((r) => r.id === input.mergedId);
    if (!survivor) {
      return { status: 'noop', survivorId: input.survivorId, reason: 'already_gone' };
    }
    if (!merged) {
      return { status: 'noop', survivorId: survivor.id, reason: 'already_gone' };
    }

    const samePersonal =
      survivor.orgId === null &&
      merged.orgId === null &&
      survivor.userId === merged.userId;
    const sameOrg =
      survivor.orgId !== null && survivor.orgId === merged.orgId;
    if (!samePersonal && !sameOrg) {
      throw new Error('cross_workspace_merge');
    }

    // Remap messages; keep survivor copy on wa_message_id collisions.
    await tx.execute(sql`
      UPDATE messages AS m
      SET conversation_id = ${input.survivorId}::uuid
      WHERE m.conversation_id = ${input.mergedId}::uuid
        AND (
          m.wa_message_id IS NULL
          OR NOT EXISTS (
            SELECT 1 FROM messages existing
            WHERE existing.conversation_id = ${input.survivorId}::uuid
              AND existing.wa_message_id = m.wa_message_id
          )
        )
    `);
    await tx
      .delete(messages)
      .where(eq(messages.conversationId, input.mergedId));

    // conversation_reads: PK (user_id, conversation_id) — fold max last_read_at.
    const loserReads = await tx
      .select()
      .from(conversationReads)
      .where(eq(conversationReads.conversationId, input.mergedId));
    for (const read of loserReads) {
      const [existing] = await tx
        .select()
        .from(conversationReads)
        .where(
          and(
            eq(conversationReads.userId, read.userId),
            eq(conversationReads.conversationId, input.survivorId),
          ),
        )
        .limit(1);
      if (existing) {
        const next =
          existing.lastReadAt >= read.lastReadAt
            ? existing.lastReadAt
            : read.lastReadAt;
        await tx
          .update(conversationReads)
          .set({ lastReadAt: next })
          .where(
            and(
              eq(conversationReads.userId, read.userId),
              eq(conversationReads.conversationId, input.survivorId),
            ),
          );
        await tx
          .delete(conversationReads)
          .where(
            and(
              eq(conversationReads.userId, read.userId),
              eq(conversationReads.conversationId, input.mergedId),
            ),
          );
      } else {
        await tx
          .update(conversationReads)
          .set({ conversationId: input.survivorId })
          .where(
            and(
              eq(conversationReads.userId, read.userId),
              eq(conversationReads.conversationId, input.mergedId),
            ),
          );
      }
    }

    await tx
      .update(viewings)
      .set({
        conversationId: input.survivorId,
        // Keep denormalized buyer_jid aligned with the survivor identity so
        // cancel-by-jid / analytics don't keep a stale @bsuid.kapso.
        ...(input.identity?.buyerJid
          ? { buyerJid: input.identity.buyerJid }
          : isPhoneBuyerJid(survivor.buyerJid)
            ? { buyerJid: survivor.buyerJid }
            : {}),
      })
      .where(eq(viewings.conversationId, input.mergedId));

    await tx
      .update(viewingFlowSessions)
      .set({
        conversationId: input.survivorId,
        ...(input.identity?.buyerJid
          ? { buyerJid: input.identity.buyerJid }
          : isPhoneBuyerJid(survivor.buyerJid)
            ? { buyerJid: survivor.buyerJid }
            : {}),
      })
      .where(eq(viewingFlowSessions.conversationId, input.mergedId));

    // Also re-key any viewings still on the loser's buyer_jid even if
    // conversation_id was already null/detached.
    if (isBsuidBuyerJid(merged.buyerJid)) {
      const nextBuyerJid =
        input.identity?.buyerJid ??
        (isPhoneBuyerJid(survivor.buyerJid) ? survivor.buyerJid : null);
      if (nextBuyerJid) {
        await tx
          .update(viewings)
          .set({ buyerJid: nextBuyerJid })
          .where(
            and(
              eq(viewings.buyerJid, merged.buyerJid),
              survivor.orgId === null
                ? and(
                    eq(viewings.userId, survivor.userId),
                    isNull(viewings.orgId),
                  )
                : eq(viewings.orgId, survivor.orgId),
            ),
          );
        await tx
          .update(viewingFlowSessions)
          .set({ buyerJid: nextBuyerJid })
          .where(
            and(
              eq(viewingFlowSessions.buyerJid, merged.buyerJid),
              eq(viewingFlowSessions.userId, survivor.userId),
            ),
          );
      }
    }

    const leadScope = and(
      eq(leads.userId, survivor.userId),
      survivor.orgId === null
        ? sql`${leads.orgId} IS NULL`
        : eq(leads.orgId, survivor.orgId),
    );
    // The leads behind either conversation. Merged ones count: they keep their
    // address, and the uniques include them.
    const nextLeadJid = input.identity?.buyerJid ?? survivor.buyerJid;
    const nextLeadBsuid =
      input.identity?.buyerBsuid !== undefined
        ? input.identity.buyerBsuid
        : (merged.buyerBsuid ?? survivor.buyerBsuid);
    const related = await tx
      .select()
      .from(leads)
      .where(
        and(
          survivor.orgId === null ? leadScope : eq(leads.orgId, survivor.orgId),
          or(
            inArray(leads.conversationId, [input.survivorId, input.mergedId]),
            inArray(leads.buyerJid, [
              survivor.buyerJid,
              merged.buyerJid,
              nextLeadJid,
            ]),
            nextLeadBsuid ? eq(leads.buyerBsuid, nextLeadBsuid) : undefined,
          ),
        ),
      )
      .orderBy(leads.id)
      .for('no key update');

    // A teammate's lead is theirs, so only this agent's leads become one.
    const openLeads: Lead[] = [];
    const openIdByRow = new Map<string, string>();
    for (const row of related) {
      const open = await followMergedLead(tx, row);
      if (row.userId !== survivor.userId || open.userId !== survivor.userId) {
        continue;
      }
      openIdByRow.set(row.id, open.id);
      if (!openLeads.some((l) => l.id === open.id)) openLeads.push(open);
    }
    const holder = related.find((l) => l.buyerJid === nextLeadJid);
    const survivorLead =
      // The lead that answers for the phone, then any other phone lead.
      (holder && isPhoneBuyerJid(nextLeadJid)
        ? openLeads.find((l) => l.id === openIdByRow.get(holder.id))
        : undefined) ??
      openLeads.find((l) => isPhoneBuyerJid(l.buyerJid)) ??
      openLeads.find((l) => l.conversationId === input.survivorId) ??
      openLeads.find((l) => l.buyerJid === survivor.buyerJid) ??
      openLeads[0];

    if (survivorLead) {
      for (const lead of openLeads) {
        if (lead.id === survivorLead.id) continue;
        await mergeLeads({
          survivorId: survivorLead.id,
          mergedId: lead.id,
          actorUserId: input.actorUserId,
          executor: tx,
        });
      }

      // Every address must keep leading to this lead. It takes the thread's
      // address, unless it has a number of its own: then a merged row holds it.
      const setJid = (id: string, buyerJid: string) =>
        tx.update(leads).set({ buyerJid }).where(eq(leads.id, id));
      const hasOwnNumber =
        isPhoneBuyerJid(survivorLead.buyerJid) &&
        survivorLead.buyerJid !== nextLeadJid;
      if (!holder) {
        const alias = hasOwnNumber
          ? related.find(
              (l) =>
                l.id !== survivorLead.id &&
                openIdByRow.has(l.id) &&
                !isPhoneBuyerJid(l.buyerJid),
            )
          : undefined;
        await setJid((alias ?? survivorLead).id, nextLeadJid);
      } else if (
        holder.id !== survivorLead.id &&
        openIdByRow.has(holder.id) &&
        !hasOwnNumber
      ) {
        await setJid(holder.id, `${nextLeadJid}#merged:${holder.id}`);
        await setJid(survivorLead.id, nextLeadJid);
      }

      const bsuidIsTeammates = related.some(
        (l) =>
          nextLeadBsuid !== null &&
          l.buyerBsuid === nextLeadBsuid &&
          l.userId !== survivor.userId,
      );
      if (nextLeadBsuid && !bsuidIsTeammates) {
        await tx
          .update(leads)
          .set({ buyerBsuid: null, buyerParentBsuid: null })
          .where(and(leadScope, eq(leads.buyerBsuid, nextLeadBsuid)));
      }
      await tx
        .update(leads)
        .set({
          conversationId: input.survivorId,
          ...(bsuidIsTeammates
            ? {}
            : {
                buyerBsuid: nextLeadBsuid,
                buyerParentBsuid:
                  input.identity?.buyerParentBsuid !== undefined
                    ? input.identity.buyerParentBsuid
                    : (merged.buyerParentBsuid ?? survivor.buyerParentBsuid),
              }),
          buyerWaUsername:
            input.identity?.buyerWaUsername !== undefined
              ? input.identity.buyerWaUsername
              : (merged.buyerWaUsername ?? survivor.buyerWaUsername),
        })
        .where(eq(leads.id, survivorLead.id));
    }

    const listingId = survivor.listingId ?? merged.listingId;
    const lastMessageAt = (() => {
      const a = survivor.lastMessageAt?.getTime() ?? 0;
      const b = merged.lastMessageAt?.getTime() ?? 0;
      if (a === 0 && b === 0) return survivor.lastMessageAt;
      return a >= b ? survivor.lastMessageAt : merged.lastMessageAt;
    })();
    const buyerName =
      input.identity?.buyerName ??
      survivor.buyerName ??
      merged.buyerName;
    const mode =
      survivor.mode === 'opted_out' || merged.mode === 'opted_out'
        ? 'opted_out'
        : survivor.mode;
    const pendingViewingOffer =
      survivor.pendingViewingOffer ?? merged.pendingViewingOffer;
    const adReferral = survivor.adReferral ?? merged.adReferral;

    // A teammate's lead keeps its agent, and leads to the thread that is left.
    await tx
      .update(leads)
      .set({ conversationId: input.survivorId })
      .where(eq(leads.conversationId, input.mergedId));

    // Free unique slots, then stamp survivor.
    await tx.delete(conversations).where(eq(conversations.id, input.mergedId));

    await tx
      .update(conversations)
      .set({
        buyerJid: input.identity?.buyerJid ?? survivor.buyerJid,
        buyerBsuid:
          input.identity?.buyerBsuid !== undefined
            ? input.identity.buyerBsuid
            : (merged.buyerBsuid ?? survivor.buyerBsuid),
        buyerParentBsuid:
          input.identity?.buyerParentBsuid !== undefined
            ? input.identity.buyerParentBsuid
            : (merged.buyerParentBsuid ?? survivor.buyerParentBsuid),
        buyerWaUsername:
          input.identity?.buyerWaUsername !== undefined
            ? input.identity.buyerWaUsername
            : (merged.buyerWaUsername ?? survivor.buyerWaUsername),
        buyerName,
        listingId,
        lastMessageAt,
        mode,
        pendingViewingOffer,
        adReferral,
      })
      .where(eq(conversations.id, input.survivorId));

    return {
      status: 'merged',
      survivorId: input.survivorId,
      mergedId: input.mergedId,
    };
  };

  if (input.executor) return run(input.executor);
  return db.transaction(run);
}

import { and, eq, sql } from 'drizzle-orm';
import {
  AssignedRecordCollisionError,
  conversations,
  db,
  isBsuidBuyerJid,
  leads,
  listings,
  lockWorkspaceTransition,
  mergeConversations,
  resolveWorkspaceScope,
  workspaceOrgId,
} from '@reeltor/db';

// Mirror of wa-runner's e164ToJid (packages/listings/src/contact.ts is not exported).
export function e164ToJid(e164: string): string {
  const digits = e164.replace(/\D/g, '');
  return `${digits}@s.whatsapp.net`;
}

/**
 * Find or create the buyer's conversation so public-page bookings join the
 * same WhatsApp thread the AI/inbox use.
 *
 * Lookup order:
 *  1. Exact phone `buyer_jid`
 *  2. Live lead on that phone → reuse linked conversation (upgrade BSUID,
 *     keep web chat threads as they are, merge if a phone thread also exists)
 *  3. Preferences-phone / buyer_bsuid bridge to a BSUID-keyed thread
 *  4. Insert a new phone-keyed thread
 */
export async function findOrCreateConversation(opts: {
  userId: string;
  listingId: string | null;
  buyerE164: string;
  buyerName: string;
}): Promise<{ conversationId: string; buyerJid: string }> {
  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, opts.userId);
    const buyerJid = e164ToJid(opts.buyerE164);
    let orgId: string | null = null;
    if (opts.listingId) {
      const [listing] = await tx
        .select({ orgId: listings.orgId })
        .from(listings)
        .where(
          and(
            eq(listings.id, opts.listingId),
            eq(listings.userId, opts.userId),
          ),
        )
        .limit(1);
      if (!listing) throw new Error('listing not found for conversation');
      orgId = listing.orgId;
    } else {
      orgId = workspaceOrgId(await resolveWorkspaceScope(opts.userId, tx));
    }
    const assignedIdentity =
      orgId === null
        ? and(
            eq(conversations.userId, opts.userId),
            sql`${conversations.orgId} IS NULL`,
          )
        : and(
            eq(conversations.userId, opts.userId),
            eq(conversations.orgId, orgId),
          );

    const [existingPhone] = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(assignedIdentity, eq(conversations.buyerJid, buyerJid)))
      .limit(1);
    if (existingPhone) return { conversationId: existingPhone.id, buyerJid };

    const leadScope =
      orgId === null
        ? and(eq(leads.userId, opts.userId), sql`${leads.orgId} IS NULL`)
        : and(eq(leads.userId, opts.userId), eq(leads.orgId, orgId));

    const [phoneLead] = await tx
      .select({
        conversationId: leads.conversationId,
        buyerBsuid: leads.buyerBsuid,
      })
      .from(leads)
      .where(
        and(
          leadScope,
          eq(leads.buyerJid, buyerJid),
          sql`${leads.mergedIntoLeadId} IS NULL`,
        ),
      )
      .limit(1);

    if (phoneLead?.conversationId) {
      const reused = await reuseLinkedConversation(tx, {
        linkedId: phoneLead.conversationId,
        buyerJid,
        buyerName: opts.buyerName,
        listingId: opts.listingId,
        userId: opts.userId,
        buyerBsuid: phoneLead.buyerBsuid,
        assignedIdentity,
      });
      if (reused) return reused;
    }

    // Lead may still be keyed on @bsuid.kapso while preferences carry the phone.
    const [prefLead] = await tx
      .select({
        conversationId: leads.conversationId,
        buyerBsuid: leads.buyerBsuid,
      })
      .from(leads)
      .where(
        and(
          leadScope,
          sql`${leads.mergedIntoLeadId} IS NULL`,
          sql`${leads.preferences}->>'phone' = ${opts.buyerE164}`,
        ),
      )
      .limit(1);

    const bridgeBsuid = phoneLead?.buyerBsuid ?? prefLead?.buyerBsuid ?? null;
    if (bridgeBsuid) {
      const [byBsuid] = await tx
        .select({
          id: conversations.id,
          buyerJid: conversations.buyerJid,
          createdAt: conversations.createdAt,
        })
        .from(conversations)
        .where(
          and(assignedIdentity, eq(conversations.buyerBsuid, bridgeBsuid)),
        )
        .limit(1);
      if (byBsuid) {
        if (isBsuidBuyerJid(byBsuid.buyerJid)) {
          const merged = await upgradeOrMergeBsuid(tx, {
            bsuidRow: byBsuid,
            buyerJid,
            buyerName: opts.buyerName,
            listingId: opts.listingId,
            userId: opts.userId,
            buyerBsuid: bridgeBsuid,
            assignedIdentity,
          });
          return merged;
        }
        return { conversationId: byBsuid.id, buyerJid };
      }
    }

    if (
      prefLead?.conversationId &&
      prefLead.conversationId !== phoneLead?.conversationId
    ) {
      const reused = await reuseLinkedConversation(tx, {
        linkedId: prefLead.conversationId,
        buyerJid,
        buyerName: opts.buyerName,
        listingId: opts.listingId,
        userId: opts.userId,
        buyerBsuid: prefLead.buyerBsuid,
        assignedIdentity,
      });
      if (reused) return reused;
    }

    if (orgId !== null) {
      const [sameTeamConversation] = await tx
        .select({ userId: conversations.userId })
        .from(conversations)
        .where(
          and(
            eq(conversations.orgId, orgId),
            eq(conversations.buyerJid, buyerJid),
          ),
        )
        .limit(1);
      if (sameTeamConversation) {
        throw new AssignedRecordCollisionError('conversation', buyerJid);
      }
    }

    const [created] = await tx
      .insert(conversations)
      .values({
        userId: opts.userId,
        orgId,
        listingId: opts.listingId,
        buyerJid,
        buyerName: opts.buyerName,
        mode: 'auto',
      })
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
    if (created) return { conversationId: created.id, buyerJid };
    const [winner] = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(assignedIdentity, eq(conversations.buyerJid, buyerJid)))
      .limit(1);
    if (!winner) {
      if (orgId !== null) {
        throw new AssignedRecordCollisionError('conversation', buyerJid);
      }
      throw new Error('findOrCreateConversation: upsert produced no row');
    }
    return { conversationId: winner.id, buyerJid };
  });
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function reuseLinkedConversation(
  tx: Tx,
  args: {
    linkedId: string;
    buyerJid: string;
    buyerName: string;
    listingId: string | null;
    userId: string;
    buyerBsuid: string | null;
    assignedIdentity: ReturnType<typeof and>;
  },
): Promise<{ conversationId: string; buyerJid: string } | null> {
  const [linked] = await tx
    .select({
      id: conversations.id,
      buyerJid: conversations.buyerJid,
      createdAt: conversations.createdAt,
    })
    .from(conversations)
    .where(eq(conversations.id, args.linkedId))
    .limit(1);
  if (!linked) return null;

  if (linked.buyerJid === args.buyerJid) {
    return { conversationId: linked.id, buyerJid: args.buyerJid };
  }

  if (linked.buyerJid.startsWith('web:')) {
    // Keep the `web:<sessionId>` identity: the open chat widget finds its thread
    // by it on every turn, and agent replies must keep reaching that widget. The
    // phone JID is returned for the viewing, so WhatsApp confirmations still work.
    await tx
      .update(conversations)
      .set({
        pendingContact: false,
        ...(args.buyerName ? { buyerName: args.buyerName } : {}),
        ...(args.listingId
          ? {
              listingId: sql`COALESCE(${conversations.listingId}, ${args.listingId}::uuid)`,
            }
          : {}),
      })
      .where(
        and(
          eq(conversations.id, linked.id),
          eq(conversations.buyerJid, linked.buyerJid),
        ),
      );
    return { conversationId: linked.id, buyerJid: args.buyerJid };
  }

  if (isBsuidBuyerJid(linked.buyerJid)) {
    return upgradeOrMergeBsuid(tx, {
      bsuidRow: linked,
      buyerJid: args.buyerJid,
      buyerName: args.buyerName,
      listingId: args.listingId,
      userId: args.userId,
      buyerBsuid: args.buyerBsuid,
      assignedIdentity: args.assignedIdentity,
    });
  }

  return null;
}

async function upgradeOrMergeBsuid(
  tx: Tx,
  args: {
    bsuidRow: { id: string; buyerJid: string; createdAt: Date };
    buyerJid: string;
    buyerName: string;
    listingId: string | null;
    userId: string;
    buyerBsuid: string | null;
    assignedIdentity: ReturnType<typeof and>;
  },
): Promise<{ conversationId: string; buyerJid: string }> {
  const [phoneTaken] = await tx
    .select({
      id: conversations.id,
      buyerJid: conversations.buyerJid,
      createdAt: conversations.createdAt,
    })
    .from(conversations)
    .where(
      and(
        args.assignedIdentity,
        eq(conversations.buyerJid, args.buyerJid),
        sql`${conversations.id} <> ${args.bsuidRow.id}`,
      ),
    )
    .limit(1);

  if (phoneTaken) {
    await mergeConversations({
      survivorId: phoneTaken.id,
      mergedId: args.bsuidRow.id,
      actorUserId: args.userId,
      identity: {
        buyerJid: args.buyerJid,
        buyerBsuid: args.buyerBsuid,
        buyerName: args.buyerName,
      },
      executor: tx,
    });
    return { conversationId: phoneTaken.id, buyerJid: args.buyerJid };
  }

  await tx
    .update(conversations)
    .set({
      buyerJid: args.buyerJid,
      ...(args.buyerName ? { buyerName: args.buyerName } : {}),
      ...(args.listingId
        ? {
            listingId: sql`COALESCE(${conversations.listingId}, ${args.listingId}::uuid)`,
          }
        : {}),
    })
    .where(eq(conversations.id, args.bsuidRow.id));
  return { conversationId: args.bsuidRow.id, buyerJid: args.buyerJid };
}

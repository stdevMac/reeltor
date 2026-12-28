import { and, eq, isNull, sql } from 'drizzle-orm';
import type { ChatLocale } from '@reeltor/conversation';
import {
  conversations,
  db,
  followMergedLead,
  isBsuidBuyerJid,
  isPhoneBuyerJid,
  leads,
  listings,
  lockBuyers,
  lockWorkspaceTransition,
  mergeConversations,
  resolveWorkspaceScope,
  touchLead,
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
 *  2. Lead on that phone (or the one it was merged into) → reuse linked conversation (upgrade BSUID,
 *     merge if a phone thread also exists; web chat threads are left alone)
 *  3. Preferences-phone / buyer_bsuid bridge to a BSUID-keyed thread
 *  4. Insert a new phone-keyed thread
 *
 * In a team the buyer may already have a teammate as their agent: the thread is
 * then theirs, so `userId` tells whom to notify.
 */
export async function findOrCreateConversation(opts: {
  userId: string;
  listingId: string | null;
  buyerE164: string;
  buyerName: string;
  /** Kept when the thread has no language yet: notices are written in it. */
  buyerLocale?: ChatLocale;
}): Promise<{ conversationId: string; buyerJid: string; userId: string }> {
  return db.transaction(async (tx) => {
    const found = await findOrCreateInTransaction(tx, opts);
    if (opts.buyerLocale) {
      await tx
        .update(conversations)
        .set({ buyerLocale: opts.buyerLocale })
        .where(
          and(
            eq(conversations.id, found.conversationId),
            isNull(conversations.buyerLocale),
          ),
        );
    }
    const [thread] = await tx
      .select({ userId: conversations.userId })
      .from(conversations)
      .where(eq(conversations.id, found.conversationId));
    return { ...found, userId: thread!.userId };
  });
}

async function findOrCreateInTransaction(
  tx: Tx,
  opts: Parameters<typeof findOrCreateConversation>[0],
): Promise<{ conversationId: string; buyerJid: string }> {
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
  await lockBuyers(tx, { orgId, userId: opts.userId });
  const threadScope =
    orgId === null
      ? and(
          eq(conversations.userId, opts.userId),
          sql`${conversations.orgId} IS NULL`,
        )
      : eq(conversations.orgId, orgId);

  const [existingPhone] = await tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(threadScope, eq(conversations.buyerJid, buyerJid)))
    .limit(1);
  if (existingPhone) return { conversationId: existingPhone.id, buyerJid };

  const leadScope =
    orgId === null
      ? and(eq(leads.userId, opts.userId), sql`${leads.orgId} IS NULL`)
      : eq(leads.orgId, orgId);

  const [phoneRow] = await tx
    .select()
    .from(leads)
    .where(and(leadScope, eq(leads.buyerJid, buyerJid)))
    .limit(1);
  const current = phoneRow && (await followMergedLead(tx, phoneRow));
  // Merged into a lead with another number: that number keeps its own thread.
  const phoneLead =
    current &&
    (current.id === phoneRow.id || !isPhoneBuyerJid(current.buyerJid))
      ? current
      : undefined;

  if (phoneLead?.conversationId) {
    const reused = await reuseLinkedConversation(tx, {
      linkedId: phoneLead.conversationId,
      buyerJid,
      buyerName: opts.buyerName,
      listingId: opts.listingId,
      userId: opts.userId,
      buyerBsuid: phoneLead.buyerBsuid,
      threadScope,
    });
    if (reused) return reused;
  }

  // Lead may still be keyed on @bsuid.kapso while preferences carry the phone.
  const [prefLead] = await tx
    .select({
      userId: leads.userId,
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
        and(threadScope, eq(conversations.buyerBsuid, bridgeBsuid)),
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
          threadScope,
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
      threadScope,
    });
    if (reused) return reused;
  }

  const [created] = await tx
    .insert(conversations)
    .values({
      userId: current?.userId ?? prefLead?.userId ?? opts.userId,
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
    .where(and(threadScope, eq(conversations.buyerJid, buyerJid)))
    .limit(1);
  if (!winner) {
    throw new Error('findOrCreateConversation: upsert produced no row');
  }
  return { conversationId: winner.id, buyerJid };
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Put a buyer who booked or asked for a viewing in the lead bank. One who is
 * already there, or whose lead was merged into another, shows as active again.
 */
export async function recordViewingLead(
  tx: Tx,
  args: {
    orgId: string | null;
    listingId: string;
    conversationId: string;
    buyerJid: string;
    phoneE164: string;
    now: Date;
  },
): Promise<void> {
  // Read here, under the buyers' lock: the thread may have just changed hands.
  const [thread] = await tx
    .select({ userId: conversations.userId })
    .from(conversations)
    .where(eq(conversations.id, args.conversationId));
  if (!thread) throw new Error('conversation not found');
  const { userId } = thread;
  const [created] = await tx
    .insert(leads)
    .values({
      userId,
      orgId: args.orgId,
      conversationId: args.conversationId,
      listingId: args.listingId,
      buyerJid: args.buyerJid,
      preferences: { source: 'viewing_request', phone: args.phoneE164 },
      state: 'soft',
      lastUpdatedAt: args.now,
      lastMessageAt: args.now,
    })
    .onConflictDoNothing()
    .returning({ id: leads.id });
  if (created) return;
  const [row] = await tx
    .select()
    .from(leads)
    .where(
      and(
        args.orgId === null
          ? and(eq(leads.userId, userId), sql`${leads.orgId} IS NULL`)
          : eq(leads.orgId, args.orgId),
        eq(leads.buyerJid, args.buyerJid),
      ),
    )
    .limit(1);
  if (!row) return;
  // A web chat stays linked until its buyer writes on WhatsApp.
  await touchLead(tx, row, { ...args, userId, replaceThread: false });
}

async function reuseLinkedConversation(
  tx: Tx,
  args: {
    linkedId: string;
    buyerJid: string;
    buyerName: string;
    listingId: string | null;
    userId: string;
    buyerBsuid: string | null;
    threadScope: ReturnType<typeof and>;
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

  // A web chat is never joined: whoever is chatting there only typed this
  // number, and would read the bookings its real owner makes.
  if (isBsuidBuyerJid(linked.buyerJid)) {
    return upgradeOrMergeBsuid(tx, {
      bsuidRow: linked,
      buyerJid: args.buyerJid,
      buyerName: args.buyerName,
      listingId: args.listingId,
      userId: args.userId,
      buyerBsuid: args.buyerBsuid,
      threadScope: args.threadScope,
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
    threadScope: ReturnType<typeof and>;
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
        args.threadScope,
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

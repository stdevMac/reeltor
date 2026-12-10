import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { recordAdminAction } from "./admin-audit";
import { db } from "./client";
import { OrgError } from "./org";
import { canOwnTeamWork, hasAssignedTeamWork } from "./team-assignment";
import { lockWorkspaceTransition } from "./workspace-scope";
import {
  assertNoOpenWorkspaceMutation,
  bumpWorkspaceAuthorityEpoch,
  reapWorkspaceMutationFence,
} from "./workspace-mutation-fence";
import {
  conversations,
  leads,
  listingImports,
  listings,
  marketingBrandMemory,
  marketingEvents,
  marketingGenerationLocks,
  marketingPosts,
  notifications,
  organizations,
  orgMembers,
  users,
  videos,
  viewings,
} from "./schema";

type Executor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

async function assertActiveMember(
  executor: Executor,
  orgId: string,
  userId: string,
): Promise<void> {
  const [m] = await executor
    .select({ id: orgMembers.id, role: orgMembers.role })
    .from(orgMembers)
    .where(
      and(
        eq(orgMembers.orgId, orgId),
        eq(orgMembers.userId, userId),
        eq(orgMembers.status, "active"),
      ),
    )
    .for("update");
  if (!m) {
    throw new OrgError(
      "target user is not an active member of the organization",
      "not_a_member",
    );
  }
  if (!canOwnTeamWork(m.role)) {
    throw new OrgError(
      "read-only viewers cannot own assigned Team work",
      "viewer_read_only",
    );
  }
}

async function lockUsers(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  userIds: string[],
): Promise<void> {
  const ids = [...new Set(userIds)].sort();
  const locked = await tx
    .select({ id: users.id })
    .from(users)
    .where(inArray(users.id, ids))
    .orderBy(users.id)
    .for("update");
  if (locked.length !== ids.length) {
    throw new OrgError("reassignment user not found", "not_found");
  }
}

async function lockWorkspaceTransitions(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  userIds: string[],
): Promise<void> {
  for (const userId of [...new Set(userIds)].sort()) {
    await lockWorkspaceTransition(tx, userId);
  }
}

/**
 * buyer_jids the target ALREADY owns for a table — moving a from-row with the
 * same buyer_jid would violate UNIQUE (user_id, buyer_jid), so those rows are
 * skipped (left with the original owner). Returns the collision set.
 */
async function collidingBuyerJids(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  table: typeof conversations | typeof leads,
  orgId: string,
  fromUserId: string,
  toUserId: string,
): Promise<Set<string>> {
  const fromRows = await tx
    .select({ buyerJid: table.buyerJid })
    .from(table)
    .where(and(eq(table.orgId, orgId), eq(table.userId, fromUserId)));
  const fromJids = fromRows.map((r) => r.buyerJid);
  if (fromJids.length === 0) return new Set();

  const targetRows = await tx
    .select({ buyerJid: table.buyerJid })
    .from(table)
    .where(
      and(
        eq(table.orgId, orgId),
        eq(table.userId, toUserId),
        inArray(table.buyerJid, fromJids),
      ),
    );
  return new Set(targetRows.map((r) => r.buyerJid));
}

/**
 * Transfer a listing to another active member. The buyer conversations tied to
 * the listing follow it (so the new owner's AI assistant handles them). A
 * conversation whose buyer the target ALREADY has is SKIPPED (left with the
 * original owner) and counted. NOTE: the live WhatsApp thread stays on the
 * original agent's number — see the multitenancy plan for that limitation.
 */
export async function reassignListing(input: {
  orgId: string;
  listingId: string;
  toUserId: string;
}): Promise<{ skippedConversations: number }> {
  return db.transaction(async (tx) => {
    const [snapshot] = await tx
      .select({ userId: listings.userId })
      .from(listings)
      .where(
        and(eq(listings.id, input.listingId), eq(listings.orgId, input.orgId)),
      );
    if (!snapshot) throw new OrgError("listing not found", "not_found");
    await lockWorkspaceTransitions(tx, [snapshot.userId, input.toUserId]);
    await lockUsers(tx, [snapshot.userId, input.toUserId]);
    await assertActiveMember(tx, input.orgId, input.toUserId);
    const [l] = await tx
      .select({ userId: listings.userId })
      .from(listings)
      .where(
        and(eq(listings.id, input.listingId), eq(listings.orgId, input.orgId)),
      )
      .for("update");
    if (!l || l.userId !== snapshot.userId) {
      throw new OrgError(
        "listing assignment changed during reassignment",
        "reassignment_conflict",
      );
    }
    const prevOwner = l.userId;
    const changedListings = await tx
      .update(listings)
      .set({ userId: input.toUserId, updatedAt: new Date() })
      .where(
        and(
          eq(listings.id, input.listingId),
          eq(listings.orgId, input.orgId),
          eq(listings.userId, prevOwner),
        ),
      )
      .returning({ id: listings.id });
    if (changedListings.length !== 1) {
      throw new OrgError(
        "listing assignment changed during reassignment",
        "reassignment_conflict",
      );
    }

    if (prevOwner === input.toUserId) return { skippedConversations: 0 };

    // Conversations tied to this listing owned by the previous owner.
    const convRows = await tx
      .select({ buyerJid: conversations.buyerJid })
      .from(conversations)
      .where(
        and(
          eq(conversations.listingId, input.listingId),
          eq(conversations.orgId, input.orgId),
          eq(conversations.userId, prevOwner),
        ),
      );
    const buyerJids = convRows.map((r) => r.buyerJid);
    let skippedConversations = 0;
    if (buyerJids.length > 0) {
      const targetRows = await tx
        .select({ buyerJid: conversations.buyerJid })
        .from(conversations)
        .where(
          and(
            eq(conversations.userId, input.toUserId),
            eq(conversations.orgId, input.orgId),
            inArray(conversations.buyerJid, buyerJids),
          ),
        );
      const collisions = new Set(targetRows.map((r) => r.buyerJid));
      skippedConversations = collisions.size;

      const movable = buyerJids.filter((j) => !collisions.has(j));
      if (movable.length > 0) {
        const changedConversations = await tx
          .update(conversations)
          .set({ userId: input.toUserId })
          .where(
            and(
              eq(conversations.listingId, input.listingId),
              eq(conversations.orgId, input.orgId),
              eq(conversations.userId, prevOwner),
              inArray(conversations.buyerJid, movable),
            ),
          )
          .returning({ id: conversations.id });
        if (changedConversations.length !== movable.length) {
          throw new OrgError(
            "listing conversations changed during reassignment",
            "reassignment_conflict",
          );
        }
      }
    }
    return { skippedConversations };
  });
}

/**
 * Hand a buyer (lead + its conversation) to another active member. The pair
 * moves ATOMICALLY: if EITHER the lead or its linked conversation collides
 * with the target's UNIQUE (user_id, buyer_jid), BOTH stay with the original
 * owner (and both are counted as skipped). Moving just one half would leave
 * lead.user_id diverging from its conversation's owner — the AI assistant of
 * one agent handling a thread whose lead belongs to another.
 */
export async function reassignLead(input: {
  orgId: string;
  leadId: string;
  toUserId: string;
}): Promise<{ skippedLeads: number; skippedConversations: number }> {
  return db.transaction(async (tx) => {
    const [snapshot] = await tx
      .select({ userId: leads.userId })
      .from(leads)
      .where(and(eq(leads.id, input.leadId), eq(leads.orgId, input.orgId)));
    if (!snapshot) throw new OrgError("lead not found", "not_found");
    await lockWorkspaceTransitions(tx, [snapshot.userId, input.toUserId]);
    await lockUsers(tx, [snapshot.userId, input.toUserId]);
    await assertActiveMember(tx, input.orgId, input.toUserId);
    const [lead] = await tx
      .select({
        userId: leads.userId,
        buyerJid: leads.buyerJid,
        conversationId: leads.conversationId,
      })
      .from(leads)
      .where(
        and(
          eq(leads.id, input.leadId),
          eq(leads.orgId, input.orgId),
          eq(leads.userId, snapshot.userId),
        ),
      );
    if (!lead) {
      throw new OrgError(
        "lead assignment changed during reassignment",
        "reassignment_conflict",
      );
    }

    if (lead.userId === input.toUserId) {
      return { skippedLeads: 0, skippedConversations: 0 };
    }

    // Collision checks for BOTH halves before moving EITHER.
    const [leadCollision] = await tx
      .select({ id: leads.id })
      .from(leads)
      .where(
        and(
          eq(leads.userId, input.toUserId),
          eq(leads.orgId, input.orgId),
          eq(leads.buyerJid, lead.buyerJid),
        ),
      );

    let conv: { id: string; buyerJid: string } | null = null;
    let convCollision = false;
    if (lead.conversationId) {
      const [c] = await tx
        .select({ id: conversations.id, buyerJid: conversations.buyerJid })
        .from(conversations)
        .where(
          and(
            eq(conversations.id, lead.conversationId),
            eq(conversations.orgId, input.orgId),
            eq(conversations.userId, lead.userId),
          ),
        );
      conv = c ?? null;
      if (!conv) {
        throw new OrgError(
          "linked conversation changed during reassignment",
          "reassignment_conflict",
        );
      }
      if (conv) {
        const [cc] = await tx
          .select({ id: conversations.id })
          .from(conversations)
          .where(
            and(
              eq(conversations.userId, input.toUserId),
              eq(conversations.orgId, input.orgId),
              eq(conversations.buyerJid, conv.buyerJid),
            ),
          );
        convCollision = !!cc;
      }
    }

    // Either half collides → the whole pair stays put.
    if (leadCollision || convCollision) {
      return { skippedLeads: 1, skippedConversations: conv ? 1 : 0 };
    }

    if (conv) {
      const changedConversations = await tx
        .update(conversations)
        .set({ userId: input.toUserId })
        .where(
          and(
            eq(conversations.id, conv.id),
            eq(conversations.orgId, input.orgId),
            eq(conversations.userId, lead.userId),
          ),
        )
        .returning({ id: conversations.id });
      if (changedConversations.length !== 1) {
        throw new OrgError(
          "linked conversation changed during reassignment",
          "reassignment_conflict",
        );
      }
    }
    const changedLeads = await tx
      .update(leads)
      .set({ userId: input.toUserId })
      .where(
        and(
          eq(leads.id, input.leadId),
          eq(leads.orgId, input.orgId),
          eq(leads.userId, lead.userId),
          eq(leads.buyerJid, lead.buyerJid),
          lead.conversationId
            ? eq(leads.conversationId, lead.conversationId)
            : isNull(leads.conversationId),
        ),
      )
      .returning({ id: leads.id });
    if (changedLeads.length !== 1) {
      throw new OrgError(
        "lead assignment changed during reassignment",
        "reassignment_conflict",
      );
    }
    return { skippedLeads: 0, skippedConversations: 0 };
  });
}

/**
 * Offboarding: move every asset owned by `fromUserId` to `toUserId` within the
 * org. Use when an agent leaves. Conversations / leads whose buyer the target
 * already has are SKIPPED (left with the departing agent) and counted, so the
 * unique (user_id, buyer_jid) constraint is never violated. Returns per-table
 * move + skip counts.
 *
 * Pair atomicity (mirrors reassignLead): the per-table collision sets are
 * UNIONED — a buyer colliding on EITHER table pins BOTH of the departing
 * agent's rows for that buyer. Excluding each set only from its own table
 * would let a mixed collision (target has only the conversation, or only the
 * lead, for that buyer) move one half of the pair, leaving lead.user_id
 * diverging from its conversation's owner.
 *
 * Source ownership is proven only by each record's immutable org_id. Historical
 * membership is deliberately irrelevant: a departed agent's Team records remain
 * movable, while their Personal and other organizations' records never do.
 */
export interface ReassignAllResult {
  listings: number;
  conversations: number;
  leads: number;
  videos: number;
  listingImports: number;
  viewings: number;
  marketingPosts: number;
  marketingEvents: number;
  marketingBrandMemories: number;
  marketingGenerationLocks: number;
  skippedConversations: number;
  skippedLeads: number;
}

interface ReassignAllInput {
  orgId: string;
  fromUserId: string;
  toUserId: string;
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function reassignAllFromAgentInTransaction(
  tx: Transaction,
  input: ReassignAllInput,
  usersAlreadyLocked = false,
): Promise<ReassignAllResult> {
  if (input.fromUserId === input.toUserId) {
    throw new OrgError(
      "cannot reassign an agent to themselves",
      "invalid_input",
    );
  }
  if (!usersAlreadyLocked) {
    await lockWorkspaceTransitions(tx, [input.fromUserId, input.toUserId]);
    await lockUsers(tx, [input.fromUserId, input.toUserId]);
  }
  await assertActiveMember(tx, input.orgId, input.toUserId);

  // Onboarding samples are disposable fixtures and retain a global one-per-
  // user key. If the target already has a sample in any workspace, discard
  // only the source Team sample bundle before moving real Team inventory.
  await tx.execute(sql`
      DELETE FROM videos scoped_video
      USING listings source_sample
      WHERE scoped_video.listing_id = source_sample.id
        AND scoped_video.org_id = ${input.orgId}::uuid
        AND scoped_video.user_id = ${input.fromUserId}::uuid
        AND source_sample.org_id = ${input.orgId}::uuid
        AND source_sample.user_id = ${input.fromUserId}::uuid
        AND source_sample.is_sample = true
        AND EXISTS (
          SELECT 1 FROM listings target_sample
          WHERE target_sample.user_id = ${input.toUserId}::uuid
            AND target_sample.is_sample = true
        )
    `);
  await tx.execute(sql`
      DELETE FROM listings source_sample
      WHERE source_sample.org_id = ${input.orgId}::uuid
        AND source_sample.user_id = ${input.fromUserId}::uuid
        AND source_sample.is_sample = true
        AND EXISTS (
          SELECT 1 FROM listings target_sample
          WHERE target_sample.user_id = ${input.toUserId}::uuid
            AND target_sample.is_sample = true
        )
    `);

  const movedListings = await tx
    .update(listings)
    .set({ userId: input.toUserId, updatedAt: new Date() })
    .where(
      and(
        eq(listings.orgId, input.orgId),
        eq(listings.userId, input.fromUserId),
      ),
    )
    .returning({ id: listings.id });

  // Collision sets per table, then UNIONED (see doc comment): a buyer
  // colliding on EITHER table pins BOTH of the agent's rows for that buyer.
  const convCollisions = await collidingBuyerJids(
    tx,
    conversations,
    input.orgId,
    input.fromUserId,
    input.toUserId,
  );
  const leadCollisions = await collidingBuyerJids(
    tx,
    leads,
    input.orgId,
    input.fromUserId,
    input.toUserId,
  );
  const pinnedJids = new Set([...convCollisions, ...leadCollisions]);

  let movedConversations: { id: string }[] = [];
  let movedLeads: { id: string }[] = [];
  if (pinnedJids.size > 0) {
    movedConversations = await tx
      .update(conversations)
      .set({ userId: input.toUserId })
      .where(
        and(
          eq(conversations.userId, input.fromUserId),
          eq(conversations.orgId, input.orgId),
          notInBuyerJids(conversations, pinnedJids),
        ),
      )
      .returning({ id: conversations.id });
    movedLeads = await tx
      .update(leads)
      .set({ userId: input.toUserId })
      .where(
        and(
          eq(leads.userId, input.fromUserId),
          eq(leads.orgId, input.orgId),
          notInBuyerJids(leads, pinnedJids),
        ),
      )
      .returning({ id: leads.id });
  } else {
    movedConversations = await tx
      .update(conversations)
      .set({ userId: input.toUserId })
      .where(
        and(
          eq(conversations.orgId, input.orgId),
          eq(conversations.userId, input.fromUserId),
        ),
      )
      .returning({ id: conversations.id });
    movedLeads = await tx
      .update(leads)
      .set({ userId: input.toUserId })
      .where(
        and(eq(leads.orgId, input.orgId), eq(leads.userId, input.fromUserId)),
      )
      .returning({ id: leads.id });
  }

  // Skip counts reflect the UNION on each side: after the moves, whatever
  // the departing agent still owns in each table is exactly its pinned rows.
  let skippedConversations = 0;
  let skippedLeads = 0;
  if (pinnedJids.size > 0) {
    const remainingConvs = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(
        and(
          eq(conversations.orgId, input.orgId),
          eq(conversations.userId, input.fromUserId),
        ),
      );
    skippedConversations = remainingConvs.length;
    const remainingLeads = await tx
      .select({ id: leads.id })
      .from(leads)
      .where(
        and(eq(leads.orgId, input.orgId), eq(leads.userId, input.fromUserId)),
      );
    skippedLeads = remainingLeads.length;
  }

  const movedVideos = await tx
    .update(videos)
    .set({ userId: input.toUserId })
    .where(
      and(eq(videos.orgId, input.orgId), eq(videos.userId, input.fromUserId)),
    )
    .returning({ id: videos.id });

  const movedListingImports = await tx
    .update(listingImports)
    .set({ userId: input.toUserId })
    .where(
      and(
        eq(listingImports.orgId, input.orgId),
        eq(listingImports.userId, input.fromUserId),
      ),
    )
    .returning({ id: listingImports.id });
  // The booking exclusion is global per human calendar, not per workspace.
  // Within this Team, a confirmed source booking beats a target pending hold.
  await tx.execute(sql`
      UPDATE viewings target
      SET status = 'cancelled',
          decided_at = now(),
          updated_at = now(),
          notes = concat_ws(E'\n', target.notes, 'Cancelled during Team reassignment: confirmed booking preserved')
      WHERE target.user_id = ${input.toUserId}::uuid
        AND target.org_id = ${input.orgId}::uuid
        AND target.status = 'pending'
        AND EXISTS (
          SELECT 1 FROM viewings source
          WHERE source.user_id = ${input.fromUserId}::uuid
            AND source.org_id = ${input.orgId}::uuid
            AND source.status = 'confirmed'
            AND tstzrange(source.start_at, source.end_at) &&
                tstzrange(target.start_at, target.end_at)
        )
    `);
  // Any remaining target booking wins. This deliberately includes Personal
  // and other-Team target rows because the DB exclusion is global, while only
  // the source row in the requested Team is cancelled.
  await tx.execute(sql`
      UPDATE viewings source
      SET status = 'cancelled',
          decided_at = now(),
          updated_at = now(),
          notes = concat_ws(E'\n', source.notes, 'Cancelled during Team reassignment: target calendar entry preserved')
      WHERE source.user_id = ${input.fromUserId}::uuid
        AND source.org_id = ${input.orgId}::uuid
        AND source.status IN ('pending', 'confirmed')
        AND EXISTS (
          SELECT 1 FROM viewings target
          WHERE target.user_id = ${input.toUserId}::uuid
            AND target.status IN ('pending', 'confirmed')
            AND tstzrange(source.start_at, source.end_at) &&
                tstzrange(target.start_at, target.end_at)
        )
    `);
  const movedViewings = await tx
    .update(viewings)
    .set({ userId: input.toUserId, updatedAt: new Date() })
    .where(
      and(
        eq(viewings.orgId, input.orgId),
        eq(viewings.userId, input.fromUserId),
      ),
    )
    .returning({ id: viewings.id });
  const movedMarketingPosts = await tx
    .update(marketingPosts)
    .set({ userId: input.toUserId })
    .where(
      and(
        eq(marketingPosts.orgId, input.orgId),
        eq(marketingPosts.userId, input.fromUserId),
      ),
    )
    .returning({ id: marketingPosts.id });
  const movedMarketingEvents = await tx
    .update(marketingEvents)
    .set({ userId: input.toUserId })
    .where(
      and(
        eq(marketingEvents.orgId, input.orgId),
        eq(marketingEvents.userId, input.fromUserId),
      ),
    )
    .returning({ id: marketingEvents.id });
  const mergedBrandMemory = await tx.execute<{ id: string }>(sql`
      UPDATE marketing_brand_memory target
      SET voice_summary = COALESCE(target.voice_summary, source.voice_summary),
          preferred_ctas = ARRAY(
            SELECT value
            FROM unnest(target.preferred_ctas || source.preferred_ctas)
              WITH ORDINALITY AS item(value, position)
            GROUP BY value
            ORDER BY MIN(position)
          ),
          preferred_hashtags = ARRAY(
            SELECT value
            FROM unnest(target.preferred_hashtags || source.preferred_hashtags)
              WITH ORDINALITY AS item(value, position)
            GROUP BY value
            ORDER BY MIN(position)
          ),
          banned_phrases = ARRAY(
            SELECT value
            FROM unnest(target.banned_phrases || source.banned_phrases)
              WITH ORDINALITY AS item(value, position)
            GROUP BY value
            ORDER BY MIN(position)
          ),
          successful_phrases = ARRAY(
            SELECT value
            FROM unnest(target.successful_phrases || source.successful_phrases)
              WITH ORDINALITY AS item(value, position)
            GROUP BY value
            ORDER BY MIN(position)
          ),
          metadata = target.metadata || source.metadata,
          last_generated_at = GREATEST(target.last_generated_at, source.last_generated_at),
          last_edited_at = GREATEST(target.last_edited_at, source.last_edited_at),
          updated_at = GREATEST(target.updated_at, source.updated_at)
      FROM marketing_brand_memory source
      WHERE target.org_id = ${input.orgId}::uuid
        AND target.user_id = ${input.toUserId}::uuid
        AND source.org_id = ${input.orgId}::uuid
        AND source.user_id = ${input.fromUserId}::uuid
      RETURNING source.id
    `);
  await tx.execute(sql`
      DELETE FROM marketing_brand_memory source
      WHERE source.org_id = ${input.orgId}::uuid
        AND source.user_id = ${input.fromUserId}::uuid
        AND EXISTS (
          SELECT 1 FROM marketing_brand_memory target
          WHERE target.org_id = ${input.orgId}::uuid
            AND target.user_id = ${input.toUserId}::uuid
        )
    `);
  const movedBrandMemory = await tx
    .update(marketingBrandMemory)
    .set({ userId: input.toUserId })
    .where(
      and(
        eq(marketingBrandMemory.orgId, input.orgId),
        eq(marketingBrandMemory.userId, input.fromUserId),
      ),
    )
    .returning({ id: marketingBrandMemory.id });
  // Generation locks are ephemeral per-assignee leases. Transferring one
  // makes it unreleasable by the source job and can block the target, so
  // dispose only the source Team lease and preserve any target lease.
  const resolvedGenerationLocks = await tx
    .delete(marketingGenerationLocks)
    .where(
      and(
        eq(marketingGenerationLocks.orgId, input.orgId),
        eq(marketingGenerationLocks.userId, input.fromUserId),
      ),
    )
    .returning({ id: marketingGenerationLocks.id });
  return {
    listings: movedListings.length,
    conversations: movedConversations.length,
    leads: movedLeads.length,
    videos: movedVideos.length,
    listingImports: movedListingImports.length,
    viewings: movedViewings.length,
    marketingPosts: movedMarketingPosts.length,
    marketingEvents: movedMarketingEvents.length,
    marketingBrandMemories: mergedBrandMemory.length + movedBrandMemory.length,
    marketingGenerationLocks: resolvedGenerationLocks.length,
    skippedConversations,
    skippedLeads,
  };
}

export async function reassignAllFromAgent(
  input: ReassignAllInput,
): Promise<ReassignAllResult> {
  return db.transaction((tx) => reassignAllFromAgentInTransaction(tx, input));
}

/**
 * Atomically move a member's Team work, revoke membership, and clear their
 * active workspace pointer. Managers must choose a target when work exists;
 * self-service leave deterministically hands work to the organization owner.
 */
export async function offboardOrganizationMember(input: {
  orgId: string;
  memberUserId: string;
  actorUserId: string;
  targetUserId?: string | null;
}): Promise<{ reassigned: ReassignAllResult | null }> {
  await reapWorkspaceMutationFence(input.memberUserId);
  const [ownerSnapshot] = await db
    .select({ ownerUserId: organizations.ownerUserId })
    .from(organizations)
    .where(eq(organizations.id, input.orgId));
  if (!ownerSnapshot) {
    throw new OrgError("organization not found", "org_not_found");
  }

  const result = await db.transaction(async (tx) => {
    const userIds = [
      input.actorUserId,
      input.memberUserId,
      ownerSnapshot.ownerUserId,
      ...(input.targetUserId ? [input.targetUserId] : []),
    ];
    await lockWorkspaceTransitions(tx, userIds);
    await assertNoOpenWorkspaceMutation(tx, input.memberUserId);
    await lockUsers(tx, userIds);

    const [org] = await tx
      .select({ ownerUserId: organizations.ownerUserId })
      .from(organizations)
      .where(eq(organizations.id, input.orgId))
      .for("update");
    if (!org) throw new OrgError("organization not found", "org_not_found");
    if (org.ownerUserId !== ownerSnapshot.ownerUserId) {
      throw new OrgError("organization owner changed", "reassignment_conflict");
    }
    if (input.memberUserId === org.ownerUserId) {
      throw new OrgError(
        "the owner can't leave their organization",
        input.actorUserId === input.memberUserId
          ? "owner_cannot_leave"
          : "cannot_remove_owner",
      );
    }

    const involvedMemberships = await tx
      .select({
        userId: orgMembers.userId,
        role: orgMembers.role,
        status: orgMembers.status,
      })
      .from(orgMembers)
      .where(
        and(
          eq(orgMembers.orgId, input.orgId),
          inArray(orgMembers.userId, [...new Set(userIds)].sort()),
        ),
      )
      .orderBy(orgMembers.userId)
      .for("update");
    const membershipByUser = new Map(
      involvedMemberships.map((membership) => [membership.userId, membership]),
    );
    const sourceMembership = membershipByUser.get(input.memberUserId);
    if (!sourceMembership || sourceMembership.status !== "active") {
      throw new OrgError("not a member of this organization", "not_a_member");
    }
    const actorMembership = membershipByUser.get(input.actorUserId);
    const selfLeave = input.actorUserId === input.memberUserId;
    if (
      !selfLeave &&
      input.actorUserId !== org.ownerUserId &&
      (!actorMembership ||
        actorMembership.status !== "active" ||
        actorMembership.role !== "manager")
    ) {
      throw new OrgError("manager access required", "forbidden");
    }
    // Mirror changeMemberRole's M1 rule: minting and un-minting managers is an
    // owner-only power. Removal is strictly more destructive than demotion, so
    // allowing it here would reopen the admin-lockout hole that rule closes.
    // selfLeave is exempt — a manager may always walk out on their own.
    if (
      !selfLeave &&
      input.actorUserId !== org.ownerUserId &&
      sourceMembership.role === "manager"
    ) {
      throw new OrgError(
        "only the owner can remove another manager",
        "owner_only",
      );
    }

    const hasWork = await hasAssignedTeamWork(
      tx,
      input.orgId,
      input.memberUserId,
    );
    const targetUserId =
      input.targetUserId ?? (selfLeave && hasWork ? org.ownerUserId : null);
    if (hasWork && !targetUserId) {
      throw new OrgError(
        "assigned Team work requires a reassignment target",
        "reassignment_required",
      );
    }
    if (targetUserId === input.memberUserId) {
      throw new OrgError(
        "cannot reassign an agent to themselves",
        "invalid_input",
      );
    }
    if (targetUserId) {
      const targetMembership = membershipByUser.get(targetUserId);
      if (!targetMembership || targetMembership.status !== "active") {
        throw new OrgError(
          "target user is not an active member of the organization",
          "not_a_member",
        );
      }
      if (!canOwnTeamWork(targetMembership.role)) {
        throw new OrgError(
          "read-only viewers cannot own assigned Team work",
          "viewer_read_only",
        );
      }
    }

    const reassigned = targetUserId
      ? await reassignAllFromAgentInTransaction(
          tx,
          {
            orgId: input.orgId,
            fromUserId: input.memberUserId,
            toUserId: targetUserId,
          },
          true,
        )
      : null;
    await tx
      .delete(marketingGenerationLocks)
      .where(
        and(
          eq(marketingGenerationLocks.orgId, input.orgId),
          eq(marketingGenerationLocks.userId, input.memberUserId),
        ),
      );
    if (await hasAssignedTeamWork(tx, input.orgId, input.memberUserId)) {
      // Collision skips (or any remaining Team inventory) are unresolved work —
      // never soft-remove while Team records still hang off the departing agent.
      // Rolling this error back keeps reassignment + membership all-or-nothing.
      throw new OrgError(
        "some Team work could not be reassigned",
        "unresolved_reassignment",
      );
    }

    const identityRows = await tx
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        brandName: users.brandName,
      })
      .from(users)
      .where(inArray(users.id, [input.actorUserId, input.memberUserId]));
    const identityById = new Map(
      identityRows.map((identity) => [identity.id, identity]),
    );
    const actorIdentity = identityById.get(input.actorUserId);
    const memberIdentity = identityById.get(input.memberUserId);
    if (!actorIdentity || !memberIdentity) {
      throw new OrgError(
        "offboarding identity changed",
        "reassignment_conflict",
      );
    }

    await tx.insert(notifications).values({
      userId: org.ownerUserId,
      orgId: input.orgId,
      kind: "member_left",
      data: {
        name:
          memberIdentity.name ??
          memberIdentity.brandName ??
          memberIdentity.email,
      },
    });
    await recordAdminAction({
      actorUserId: input.actorUserId,
      actorEmail: actorIdentity.email,
      action: "org.member.offboard",
      targetType: "user",
      targetId: input.memberUserId,
      metadata: {
        scope: "organization",
        orgId: input.orgId,
        memberUserId: input.memberUserId,
        targetUserId,
      },
      tx,
    });

    const removed = await tx
      .update(orgMembers)
      .set({ status: "removed", updatedAt: new Date() })
      .where(
        and(
          eq(orgMembers.orgId, input.orgId),
          eq(orgMembers.userId, input.memberUserId),
          eq(orgMembers.status, "active"),
        ),
      )
      .returning({ id: orgMembers.id });
    if (removed.length !== 1) {
      throw new OrgError(
        "membership changed during offboarding",
        "reassignment_conflict",
      );
    }
    await tx
      .update(users)
      .set({ activeOrgId: null })
      .where(
        and(
          eq(users.id, input.memberUserId),
          eq(users.activeOrgId, input.orgId),
        ),
      );
    await bumpWorkspaceAuthorityEpoch(tx, input.memberUserId);
    return { reassigned };
  });
  return result;
}

/** WHERE buyer_jid NOT IN (collisions) for a table, as a Drizzle condition. */
function notInBuyerJids(
  table: typeof conversations | typeof leads,
  collisions: Set<string>,
) {
  // A single !== per collided jid: the set is bounded by the number of buyers
  // the target already shares with the departing agent (small in practice).
  return and(...[...collisions].map((j) => ne(table.buyerJid, j)));
}

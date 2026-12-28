import { and, eq, gte, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import {
  accounts,
  agentProfile,
  assistantEscalations,
  availabilityWindows,
  briefingSends,
  conversations,
  db,
  enqueueCleanupJobs,
  assertNoOpenWorkspaceMutation,
  bumpWorkspaceAuthorityEpoch,
  jobSteps,
  leads,
  listingEvents,
  listingImports,
  listingPhotos,
  listings,
  lockBuyers,
  lockWorkspaceTransition,
  marketingBrandMemory,
  marketingEvents,
  marketingGenerationLocks,
  marketingPostAssets,
  marketingPosts,
  matchScores,
  messages,
  opsAssistantFeedback,
  opsAssistantMessages,
  opsAssistantThreads,
  opsAssistantToolCalls,
  organizations,
  orgMembers,
  reapWorkspaceMutationFence,
  schedulingSettings,
  sessions,
  users,
  videoEvents,
  videos,
  viewings,
  whatsappSessions,
  WorkspaceMutationInProgressError,
  type NewCleanupJob,
  type Tx,
} from '@reeltor/db';
import { isAdmin } from '@/lib/admin';
import { notifyViewingsCancelled } from '@/lib/cancel-listing-viewings';

// Account deletion — GDPR/CCPA "right to be forgotten".
//
// Erases every inventoried user-data row in a single transaction, then enqueues
// durable post-erasure cleanup jobs (R2 / provider) in the SAME transaction so
// an enqueue failure rolls the DB erasure back. A worker later claims those
// jobs with FOR UPDATE SKIP LOCKED and retries with backoff.

export type DeleteAccountResult =
  | { ok: true }
  | {
      ok: false;
      reason:
        | 'workspace_mutation_in_progress'
        | 'last_admin'
        | 'db_error';
      detail?: string;
    };

/** Injectable only for tests (e.g. force enqueue failure → rollback). */
export interface DeleteAccountDeps {
  enqueueCleanupJobs?: typeof enqueueCleanupJobs;
  afterUserLockForTests?: () => Promise<void>;
  afterMediaCollectionForTests?: () => Promise<void>;
}

interface ResidualScope {
  listingIds: string[];
  conversationIds: string[];
  leadIds: string[];
  videoIds: string[];
  marketingPostIds: string[];
  opsThreadIds: string[];
}

class LastAdminError extends Error {}

/**
 * Erasing an owner erases the team's shared work too. Self-service deletion
 * asks for the teammates to be removed first, so nobody loses their listings to
 * someone else's click.
 */
export async function ownsTeamWithMembers(userId: string): Promise<boolean> {
  const [member] = await db
    .select({ userId: orgMembers.userId })
    .from(orgMembers)
    .innerJoin(organizations, eq(organizations.id, orgMembers.orgId))
    .where(
      and(
        eq(organizations.ownerUserId, userId),
        ne(orgMembers.userId, userId),
        // Removing a teammate keeps their row, marked as removed.
        eq(orgMembers.status, 'active'),
      ),
    )
    .limit(1);
  return Boolean(member);
}

/**
 * Without an admin nobody can manage the instance, and with zero users /setup
 * opens again and hands it to the first visitor.
 */
async function isLastAdmin(tx: Tx, userId: string): Promise<boolean> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended('account-delete:admins', 0))`,
  );
  const candidates = await tx
    .select({
      id: users.id,
      role: users.role,
      email: users.email,
      emailVerified: users.emailVerified,
    })
    .from(users)
    .where(or(eq(users.role, 'admin'), isNotNull(users.emailVerified)));
  const admins = candidates.filter((user) => isAdmin(user));
  return admins.length === 1 && admins[0]!.id === userId;
}

export async function deleteAccount(
  userId: string,
  deps: DeleteAccountDeps = {},
): Promise<DeleteAccountResult> {
  const enqueue = deps.enqueueCleanupJobs ?? enqueueCleanupJobs;

  try {
    // Persist any conservative expiry transition before the deletion
    // transaction. In particular, an expired provider call becomes
    // resolution_required even though deletion is then rejected.
    await reapWorkspaceMutationFence(userId);
    const outcome = await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`account-delete:${userId}`}, 0))`,
      );
      // Resolve every Team owner that can receive this user's assigned work,
      // then lock ALL involved users before touching Team rows/media. The 0080
      // assignment trigger also locks destination users; pre-locking the full
      // set prevents member-delete (member → rows → owner) from deadlocking a
      // concurrent owner-delete (owner → rows). Sorted order also composes with
      // direct reassignment/offboarding user locks.
      const assignmentOwners = await tx.execute<{
        orgId: string;
        ownerUserId: string;
      }>(sql`
        WITH assigned_orgs AS (
          SELECT org_id FROM public.org_members WHERE user_id = ${userId}::uuid
          UNION SELECT org_id FROM public.listings WHERE user_id = ${userId}::uuid AND org_id IS NOT NULL
          UNION SELECT org_id FROM public.conversations WHERE user_id = ${userId}::uuid AND org_id IS NOT NULL
          UNION SELECT org_id FROM public.leads WHERE user_id = ${userId}::uuid AND org_id IS NOT NULL
          UNION SELECT org_id FROM public.videos WHERE user_id = ${userId}::uuid AND org_id IS NOT NULL
          UNION SELECT org_id FROM public.listing_imports WHERE user_id = ${userId}::uuid AND org_id IS NOT NULL
          UNION SELECT org_id FROM public.viewings WHERE user_id = ${userId}::uuid AND org_id IS NOT NULL
          UNION SELECT org_id FROM public.marketing_posts WHERE user_id = ${userId}::uuid AND org_id IS NOT NULL
          UNION SELECT org_id FROM public.marketing_events WHERE user_id = ${userId}::uuid AND org_id IS NOT NULL
          UNION SELECT org_id FROM public.marketing_brand_memory WHERE user_id = ${userId}::uuid AND org_id IS NOT NULL
          UNION SELECT org_id FROM public.marketing_generation_locks WHERE user_id = ${userId}::uuid AND org_id IS NOT NULL
        )
        SELECT org.id AS "orgId", org.owner_user_id AS "ownerUserId"
        FROM public.organizations org
        WHERE org.id IN (SELECT org_id FROM assigned_orgs)
           OR org.owner_user_id = ${userId}::uuid
        ORDER BY org.id
      `);
      // Deleting an owner also destroys the workspaces they own, changing the
      // authority of every member in those workspaces. Discover those actors
      // before taking any user/domain row lock, then serialize all authority
      // transitions in stable order. An open provider mutation on any member
      // blocks the workspace deletion instead of racing the org cascade.
      const ownedWorkspaceMembers = await tx
        .select({ userId: orgMembers.userId })
        .from(orgMembers)
        .innerJoin(
          organizations,
          eq(organizations.id, orgMembers.orgId),
        )
        .where(eq(organizations.ownerUserId, userId));
      if (await isLastAdmin(tx, userId)) throw new LastAdminError();
      const authorityUserIds = [
        ...new Set([
          userId,
          ...ownedWorkspaceMembers.map((row) => row.userId),
        ]),
      ].sort();
      // Provider-mutation lock order is transition -> fence -> user/domain.
      for (const authorityUserId of authorityUserIds) {
        await lockWorkspaceTransition(tx, authorityUserId);
      }
      // A concurrently running member deletion may have won before we acquired
      // that member's transition lock. Treat an already-deleted participant as
      // settled; never try to recreate a fence row whose user FK is gone.
      const liveAuthorityRows = await tx
        .select({ id: users.id })
        .from(users)
        .where(inArray(users.id, authorityUserIds));
      const liveAuthorityUserIds = authorityUserIds.filter((id) =>
        liveAuthorityRows.some((row) => row.id === id),
      );
      for (const authorityUserId of liveAuthorityUserIds) {
        await assertNoOpenWorkspaceMutation(tx, authorityUserId);
      }
      for (const { orgId } of assignmentOwners) {
        await lockBuyers(tx, { orgId, userId });
      }
      const involvedUserIds = [
        ...new Set([
          ...authorityUserIds,
          ...assignmentOwners.map((row) => row.ownerUserId),
        ]),
      ].sort();
      await tx
        .select({ id: users.id })
        .from(users)
        .where(inArray(users.id, involvedUserIds))
        .orderBy(users.id)
        .for('update');
      await deps.afterUserLockForTests?.();

      // An owner deletion destroys every org they own. Inventory and erase the
      // whole immutable Team scope, regardless of which member is currently
      // assigned to each row; otherwise ON DELETE RESTRICT blocks the org
      // cascade and member-authored provider media is orphaned.
      const ownedOrgs = await tx
        .select({ id: organizations.id })
        .from(organizations)
        .where(eq(organizations.ownerUserId, userId))
        .for('update');
      const ownedOrgIds = ownedOrgs.map((o) => o.id);
      const r2Keys = await collectUserR2Keys(tx, userId, ownedOrgIds);
      const providerPayloads = await collectProviderPayloads(
        tx,
        userId,
        ownedOrgIds,
      );
      await deps.afterMediaCollectionForTests?.();

      // Team records belong to the organization, not the departing member.
      // Move their assignment to the organization owner before any user-keyed
      // erasure or FK cascade runs. Personal rows remain attributed to the
      // member and are erased below.
      await reassignDepartingMemberTeamRows(tx, userId);

      const userListings = await tx
        .select({ id: listings.id })
        .from(listings)
        .where(
          ownedOrgIds.length > 0
            ? or(
                eq(listings.userId, userId),
                inArray(listings.orgId, ownedOrgIds),
              )
            : eq(listings.userId, userId),
        );
      const listingIds = userListings.map((l) => l.id);

      const userConversations = await tx
        .select({ id: conversations.id })
        .from(conversations)
        .where(
          ownedOrgIds.length > 0
            ? or(
                eq(conversations.userId, userId),
                inArray(conversations.orgId, ownedOrgIds),
              )
            : eq(conversations.userId, userId),
        );
      const conversationIds = userConversations.map((c) => c.id);

      const userLeads = await tx
        .select({ id: leads.id })
        .from(leads)
        .where(
          ownedOrgIds.length > 0
            ? or(eq(leads.userId, userId), inArray(leads.orgId, ownedOrgIds))
            : eq(leads.userId, userId),
        );
      const leadIds = userLeads.map((l) => l.id);

      const userVideos = await tx
        .select({ id: videos.id })
        .from(videos)
        .where(
          ownedOrgIds.length > 0
            ? or(eq(videos.userId, userId), inArray(videos.orgId, ownedOrgIds))
            : eq(videos.userId, userId),
        );
      const videoIds = userVideos.map((v) => v.id);

      const userMarketingPosts = await tx
        .select({ id: marketingPosts.id })
        .from(marketingPosts)
        .where(
          ownedOrgIds.length > 0
            ? or(
                eq(marketingPosts.userId, userId),
                inArray(marketingPosts.orgId, ownedOrgIds),
              )
            : eq(marketingPosts.userId, userId),
        );
      const marketingPostIds = userMarketingPosts.map((p) => p.id);

      const userOpsThreads = await tx
        .select({ id: opsAssistantThreads.id })
        .from(opsAssistantThreads)
        .where(eq(opsAssistantThreads.userId, userId));
      const opsThreadIds = userOpsThreads.map((t) => t.id);

      // ── Conversation / lead graph ──────────────────────────────────────────
      if (conversationIds.length > 0) {
        await tx
          .delete(messages)
          .where(inArray(messages.conversationId, conversationIds));
      }

      if (listingIds.length > 0) {
        await tx
          .delete(matchScores)
          .where(inArray(matchScores.listingId, listingIds));
      }
      if (leadIds.length > 0) {
        await tx
          .delete(matchScores)
          .where(inArray(matchScores.leadId, leadIds));
      }

      // Buyer PII in viewings — delete before user cascade.
      await tx
        .delete(viewings)
        .where(
          ownedOrgIds.length > 0
            ? or(
                eq(viewings.userId, userId),
                inArray(viewings.orgId, ownedOrgIds),
              )
            : eq(viewings.userId, userId),
        );
      if (leadIds.length > 0) {
        await tx.delete(leads).where(inArray(leads.id, leadIds));
      }
      if (conversationIds.length > 0) {
        await tx
          .delete(conversations)
          .where(inArray(conversations.id, conversationIds));
      }

      // ── Listings + media children ──────────────────────────────────────────
      if (listingIds.length > 0) {
        await tx
          .delete(listingEvents)
          .where(inArray(listingEvents.listingId, listingIds));
        await tx
          .delete(listingPhotos)
          .where(inArray(listingPhotos.listingId, listingIds));
      }
      await tx.delete(listingEvents).where(eq(listingEvents.userId, userId));

      // Marketing posts reference listings (SET NULL) — clear them first so
      // residual listing checks stay clean and keys were already collected.
      if (marketingPostIds.length > 0) {
        await tx
          .delete(marketingPostAssets)
          .where(inArray(marketingPostAssets.postId, marketingPostIds));
      }
      await tx
        .delete(marketingEvents)
        .where(
          ownedOrgIds.length > 0
            ? or(
                eq(marketingEvents.userId, userId),
                inArray(marketingEvents.orgId, ownedOrgIds),
              )
            : eq(marketingEvents.userId, userId),
        );
      if (marketingPostIds.length > 0) {
        await tx
          .delete(marketingPosts)
          .where(inArray(marketingPosts.id, marketingPostIds));
      }
      await tx
        .delete(marketingBrandMemory)
        .where(
          ownedOrgIds.length > 0
            ? or(
                eq(marketingBrandMemory.userId, userId),
                inArray(marketingBrandMemory.orgId, ownedOrgIds),
              )
            : eq(marketingBrandMemory.userId, userId),
        );
      await tx
        .delete(marketingGenerationLocks)
        .where(
          ownedOrgIds.length > 0
            ? or(
                eq(marketingGenerationLocks.userId, userId),
                inArray(marketingGenerationLocks.orgId, ownedOrgIds),
              )
            : eq(marketingGenerationLocks.userId, userId),
        );

      if (listingIds.length > 0) {
        await tx.delete(listings).where(inArray(listings.id, listingIds));
      }

      // ── Videos + children ──────────────────────────────────────────────────
      if (videoIds.length > 0) {
        await tx.delete(jobSteps).where(inArray(jobSteps.videoId, videoIds));
        await tx
          .delete(videoEvents)
          .where(inArray(videoEvents.videoId, videoIds));
      }
      if (videoIds.length > 0) {
        await tx.delete(videos).where(inArray(videos.id, videoIds));
      }

      // ── Ops assistant ──────────────────────────────────────────────────────
      await tx
        .delete(opsAssistantToolCalls)
        .where(eq(opsAssistantToolCalls.userId, userId));
      await tx
        .delete(opsAssistantFeedback)
        .where(eq(opsAssistantFeedback.userId, userId));
      await tx
        .delete(opsAssistantMessages)
        .where(eq(opsAssistantMessages.userId, userId));
      await tx
        .delete(opsAssistantThreads)
        .where(eq(opsAssistantThreads.userId, userId));

      // ── Set-null PII (must not survive as orphaned contact data) ──────────
      await tx
        .delete(assistantEscalations)
        .where(eq(assistantEscalations.userId, userId));

      // ── Briefings / scheduling / imports ───────────────────────────────────
      await tx.delete(briefingSends).where(eq(briefingSends.userId, userId));
      await tx
        .delete(availabilityWindows)
        .where(eq(availabilityWindows.userId, userId));
      await tx
        .delete(schedulingSettings)
        .where(eq(schedulingSettings.userId, userId));
      await tx
        .delete(listingImports)
        .where(
          ownedOrgIds.length > 0
            ? or(
                eq(listingImports.userId, userId),
                inArray(listingImports.orgId, ownedOrgIds),
              )
            : eq(listingImports.userId, userId),
        );

      // ── WA / profile / auth ────────────────────────────────────────────────
      await tx
        .delete(whatsappSessions)
        .where(eq(whatsappSessions.userId, userId));
      await tx.delete(agentProfile).where(eq(agentProfile.userId, userId));
      await tx.delete(accounts).where(eq(accounts.userId, userId));
      await tx.delete(sessions).where(eq(sessions.userId, userId));

      // Durable provider cleanup — same transaction as the erasure.
      const jobs = buildCleanupJobs({
        userId,
        r2Keys,
        providerPayloads,
      });
      await enqueue(tx, jobs);

      // The owned organization cascade changes every surviving member back to
      // Personal scope. Advance their epoch in this same transition before the
      // organization disappears so no stale authorization proof can survive.
      for (const authorityUserId of liveAuthorityUserIds) {
        if (authorityUserId !== userId) {
          await bumpWorkspaceAuthorityEpoch(tx, authorityUserId);
        }
      }

      // users — last.
      await tx.delete(users).where(eq(users.id, userId));

      await assertNoResidualRows(tx, userId, {
        listingIds,
        conversationIds,
        leadIds,
        videoIds,
        marketingPostIds,
        opsThreadIds,
      });
      return 'deleted' as const;
    });
    void outcome;
  } catch (err) {
    if (err instanceof WorkspaceMutationInProgressError) {
      return { ok: false, reason: 'workspace_mutation_in_progress' };
    }
    if (err instanceof LastAdminError) {
      return { ok: false, reason: 'last_admin' };
    }
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: 'db_error', detail };
  }

  return { ok: true };
}

/**
 * Preserve organization-owned work when a non-owner member deletes their
 * account. Scope is immutable: only the assignment (`user_id`) changes and
 * `org_id` is never rewritten. Owner-authored rows are intentionally left in
 * place because deleting an owner deletes the organization itself.
 */
async function reassignDepartingMemberTeamRows(
  tx: Tx,
  userId: string,
): Promise<void> {
  // Sample inventory is a disposable onboarding fixture and carries a legacy
  // global per-user uniqueness key. If the owner already has a sample, moving
  // the member's sample would violate that key; discard the duplicate bundle
  // before moving real Team inventory.
  await tx.execute(sql`
    DELETE FROM videos scoped_video
    USING listings departing, organizations org
    WHERE scoped_video.listing_id = departing.id
      AND departing.user_id = ${userId}::uuid
      AND departing.org_id = org.id
      AND departing.is_sample = true
      AND org.owner_user_id <> ${userId}::uuid
      AND EXISTS (
        SELECT 1 FROM listings owner_sample
        WHERE owner_sample.user_id = org.owner_user_id
          AND owner_sample.is_sample = true
      )
  `);
  await tx.execute(sql`
    DELETE FROM listings departing
    USING organizations org
    WHERE departing.user_id = ${userId}::uuid
      AND departing.org_id = org.id
      AND departing.is_sample = true
      AND org.owner_user_id <> ${userId}::uuid
      AND EXISTS (
        SELECT 1 FROM listings owner_sample
        WHERE owner_sample.user_id = org.owner_user_id
          AND owner_sample.is_sample = true
      )
  `);

  // These per-assignee tables can already contain an owner row for the same
  // Team. Collapse the departing member's ephemeral/per-user row first so the
  // partial (org_id,user_id) unique indexes cannot block reassignment.
  await tx.execute(sql`
    UPDATE marketing_brand_memory owner_row
    SET voice_summary = COALESCE(owner_row.voice_summary, departing.voice_summary),
        preferred_ctas = ARRAY(
          SELECT DISTINCT value FROM unnest(owner_row.preferred_ctas || departing.preferred_ctas) value
        ),
        preferred_hashtags = ARRAY(
          SELECT DISTINCT value FROM unnest(owner_row.preferred_hashtags || departing.preferred_hashtags) value
        ),
        banned_phrases = ARRAY(
          SELECT DISTINCT value FROM unnest(owner_row.banned_phrases || departing.banned_phrases) value
        ),
        successful_phrases = ARRAY(
          SELECT DISTINCT value FROM unnest(owner_row.successful_phrases || departing.successful_phrases) value
        ),
        metadata = owner_row.metadata || departing.metadata,
        last_generated_at = GREATEST(owner_row.last_generated_at, departing.last_generated_at),
        last_edited_at = GREATEST(owner_row.last_edited_at, departing.last_edited_at),
        updated_at = GREATEST(owner_row.updated_at, departing.updated_at)
    FROM marketing_brand_memory departing, organizations org
    WHERE departing.user_id = ${userId}::uuid
      AND departing.org_id = org.id
      AND owner_row.org_id = departing.org_id
      AND owner_row.user_id = org.owner_user_id
      AND org.owner_user_id <> ${userId}::uuid
  `);
  await tx.execute(sql`
    DELETE FROM marketing_brand_memory departing
    USING organizations org
    WHERE departing.user_id = ${userId}::uuid
      AND departing.org_id = org.id
      AND org.owner_user_id <> ${userId}::uuid
      AND EXISTS (
        SELECT 1 FROM marketing_brand_memory owner_row
        WHERE owner_row.org_id = departing.org_id
          AND owner_row.user_id = org.owner_user_id
      )
  `);
  await tx.execute(sql`
    DELETE FROM marketing_generation_locks departing
    USING organizations org
    WHERE departing.user_id = ${userId}::uuid
      AND departing.org_id = org.id
      AND org.owner_user_id <> ${userId}::uuid
      AND EXISTS (
        SELECT 1 FROM marketing_generation_locks owner_row
        WHERE owner_row.org_id = departing.org_id
          AND owner_row.user_id = org.owner_user_id
      )
  `);

  // listing_events has no org_id of its own; it inherits scope from the
  // authoritative listing parent. Preserve Team analytics by moving member
  // attribution to the Team owner before the departing user FK can cascade.
  // Personal-listing events remain attributed to the member and are erased.
  await tx.execute(sql`
    UPDATE listing_events event
    SET user_id = org.owner_user_id
    FROM listings listing, organizations org
    WHERE event.listing_id = listing.id
      AND event.user_id = ${userId}::uuid
      AND listing.org_id = org.id
      AND org.owner_user_id <> ${userId}::uuid
  `);

  // Resolve the scheduling exclusion before moving Team viewings to the owner.
  // Confirmed business wins over a pending hold; when both have equal status,
  // the owner's existing calendar entry wins. Losing rows are retained as
  // cancelled history and can then be reassigned without violating overlap.
  const cancelledForOwner = await tx.execute<{ id: string }>(sql`
    UPDATE viewings owner_viewing
    SET status = 'cancelled', decided_at = now(), updated_at = now(),
        notes = concat_ws(E'\n', owner_viewing.notes, 'Cancelled during member account deletion: confirmed Team viewing preserved')
    FROM organizations org
    WHERE owner_viewing.user_id = org.owner_user_id
      AND owner_viewing.org_id = org.id
      AND owner_viewing.status = 'pending'
      AND EXISTS (
        SELECT 1 FROM viewings departing
        WHERE departing.user_id = ${userId}::uuid
          AND departing.org_id = org.id
          AND departing.status = 'confirmed'
          AND tstzrange(departing.start_at, departing.end_at) &&
              tstzrange(owner_viewing.start_at, owner_viewing.end_at)
      )
    RETURNING owner_viewing.id
  `);
  const cancelledForMember = await tx.execute<{ id: string }>(sql`
    UPDATE viewings departing
    SET status = 'cancelled', decided_at = now(), updated_at = now(),
        notes = concat_ws(E'\n', departing.notes, 'Cancelled during account deletion: owner calendar entry preserved')
    FROM organizations org
    WHERE departing.user_id = ${userId}::uuid
      AND departing.org_id = org.id
      AND departing.status IN ('pending', 'confirmed')
      AND EXISTS (
        SELECT 1 FROM viewings owner_viewing
        WHERE owner_viewing.user_id = org.owner_user_id
          AND owner_viewing.org_id = org.id
          AND owner_viewing.status IN ('pending', 'confirmed')
          AND tstzrange(departing.start_at, departing.end_at) &&
              tstzrange(owner_viewing.start_at, owner_viewing.end_at)
      )
    RETURNING departing.id
  `);

  // Parent/root tables first. Team child-integrity checks compare immutable
  // org_id, so changing assignment inside the same Team is always valid.
  for (const table of [
    'listings',
    'conversations',
    'leads',
    'videos',
    'listing_imports',
    'viewings',
    'marketing_posts',
    'marketing_events',
    'marketing_brand_memory',
    'marketing_generation_locks',
  ] as const) {
    await tx.execute(sql`
      UPDATE ${sql.raw(table)} AS scoped
      SET user_id = org.owner_user_id
      FROM organizations AS org
      WHERE scoped.user_id = ${userId}::uuid
        AND scoped.org_id = org.id
        AND org.owner_user_id <> ${userId}::uuid
    `);
  }

  // The visits now hang off the owner, who tells the buyers.
  const cancelledIds = [...cancelledForOwner, ...cancelledForMember].map(
    (row) => row.id,
  );
  if (cancelledIds.length === 0) return;
  const cancelled = await tx
    .select()
    .from(viewings)
    .where(
      and(
        inArray(viewings.id, cancelledIds),
        ne(viewings.userId, userId),
        gte(viewings.startAt, new Date()),
      ),
    );
  await notifyViewingsCancelled(tx, cancelled, 'agent');
}

function buildCleanupJobs(args: {
  userId: string;
  r2Keys: string[];
  providerPayloads: Array<Record<string, unknown>>;
}): NewCleanupJob[] {
  const jobs: NewCleanupJob[] = [];
  if (args.r2Keys.length > 0) {
    jobs.push({
      userIdSnapshot: args.userId,
      kind: 'r2_delete',
      payload: { keys: args.r2Keys },
    });
  }
  for (const providerPayload of args.providerPayloads) {
    jobs.push({
      userIdSnapshot: args.userId,
      kind: 'provider_delete',
      payload: providerPayload,
    });
  }
  return jobs;
}

async function collectProviderPayloads(
  tx: Tx,
  userId: string,
  ownedOrgIds: string[],
): Promise<Array<Record<string, unknown>>> {
  const payloads: Array<Record<string, unknown>> = [];
  const [wa] = await tx
    .select({
      phoneNumberId: whatsappSessions.phoneNumberId,
      kapsoCustomerId: whatsappSessions.kapsoCustomerId,
    })
    .from(whatsappSessions)
    .where(eq(whatsappSessions.userId, userId))
    .for('update');
  if (wa && (wa.phoneNumberId || wa.kapsoCustomerId)) {
    payloads.push({
      provider: 'kapso',
      ...(wa.phoneNumberId ? { phoneNumberId: wa.phoneNumberId } : {}),
      ...(wa.kapsoCustomerId ? { kapsoCustomerId: wa.kapsoCustomerId } : {}),
    });
  }

  // Foreign Team videos survive a member deletion and are reassigned to that
  // Team's owner. An owner deletion destroys its owned Team scopes, so include
  // every hosted video in those orgs regardless of current assignee.
  const hostedVideos = await tx
    .select({ streamableUrl: videos.outputStreamableUrl })
    .from(videos)
    .where(
      ownedOrgIds.length > 0
        ? or(
            and(eq(videos.userId, userId), isNull(videos.orgId)),
            inArray(videos.orgId, ownedOrgIds),
          )
        : and(eq(videos.userId, userId), isNull(videos.orgId)),
    )
    .for('update');
  for (const video of hostedVideos) {
    const shortcode = streamableShortcode(video.streamableUrl);
    if (shortcode) {
      payloads.push({ provider: 'streamable', shortcode });
    }
  }
  return payloads;
}

function streamableShortcode(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (!['streamable.com', 'www.streamable.com'].includes(parsed.hostname)) {
      return null;
    }
    const [shortcode] = parsed.pathname.split('/').filter(Boolean);
    return shortcode || null;
  } catch {
    return null;
  }
}

/** Collect every R2 object key owned by the user across inventoried media families. */
async function collectUserR2Keys(
  tx: Tx,
  userId: string,
  ownedOrgIds: string[],
): Promise<string[]> {
  const userListings = await tx
    .select({ id: listings.id })
    .from(listings)
    .where(
      ownedOrgIds.length > 0
        ? or(
            and(eq(listings.userId, userId), isNull(listings.orgId)),
            inArray(listings.orgId, ownedOrgIds),
          )
        : and(eq(listings.userId, userId), isNull(listings.orgId)),
    )
    .for('update');
  const listingIds = userListings.map((l) => l.id);

  const userConversations = await tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      ownedOrgIds.length > 0
        ? or(
            and(eq(conversations.userId, userId), isNull(conversations.orgId)),
            inArray(conversations.orgId, ownedOrgIds),
          )
        : and(eq(conversations.userId, userId), isNull(conversations.orgId)),
    )
    .for('update');
  const conversationIds = userConversations.map((c) => c.id);

  const userMarketingPosts = await tx
    .select({
      id: marketingPosts.id,
      heroPhotoR2Key: marketingPosts.heroPhotoR2Key,
      r2Key1x1: marketingPosts.r2Key1x1,
      r2Key9x16: marketingPosts.r2Key9x16,
    })
    .from(marketingPosts)
    .where(
      ownedOrgIds.length > 0
        ? or(
            and(
              eq(marketingPosts.userId, userId),
              isNull(marketingPosts.orgId),
            ),
            inArray(marketingPosts.orgId, ownedOrgIds),
          )
        : and(eq(marketingPosts.userId, userId), isNull(marketingPosts.orgId)),
    )
    .for('update');
  const marketingPostIds = userMarketingPosts.map((p) => p.id);

  const [
    photoRows,
    videoRows,
    profileRows,
    userRows,
    importRows,
    assetRows,
    messageRows,
  ] = await Promise.all([
    listingIds.length
      ? tx
          .select({
            r2Key: listingPhotos.r2Key,
            touchedUpR2Key: listingPhotos.touchedUpR2Key,
          })
          .from(listingPhotos)
          .where(inArray(listingPhotos.listingId, listingIds))
          .for('update')
      : Promise.resolve(
          [] as Array<{ r2Key: string; touchedUpR2Key: string | null }>,
        ),
    tx
      .select({
        outputMasterR2Key: videos.outputMasterR2Key,
        outputPortraitR2Key: videos.outputPortraitR2Key,
        r2Key9x16: videos.r2Key9x16,
        r2Key1x1: videos.r2Key1x1,
        r2KeyWhatsapp: videos.r2KeyWhatsapp,
        r2Key16x9Unbranded: videos.r2Key16x9Unbranded,
        sourcePhotos: videos.sourcePhotos,
      })
      .from(videos)
      .where(
        ownedOrgIds.length > 0
          ? or(
              and(eq(videos.userId, userId), isNull(videos.orgId)),
              inArray(videos.orgId, ownedOrgIds),
            )
          : and(eq(videos.userId, userId), isNull(videos.orgId)),
      )
      .for('update'),
    tx
      .select({
        avatarR2Key: agentProfile.avatarR2Key,
        voiceSampleR2Key: agentProfile.voiceSampleR2Key,
      })
      .from(agentProfile)
      .where(eq(agentProfile.userId, userId))
      .for('update'),
    tx
      .select({ brandLogoR2Key: users.brandLogoR2Key })
      .from(users)
      .where(eq(users.id, userId))
      .for('update'),
    tx
      .select({ payload: listingImports.payload })
      .from(listingImports)
      .where(
        ownedOrgIds.length > 0
          ? or(
              and(
                eq(listingImports.userId, userId),
                isNull(listingImports.orgId),
              ),
              inArray(listingImports.orgId, ownedOrgIds),
            )
          : and(
              eq(listingImports.userId, userId),
              isNull(listingImports.orgId),
            ),
      )
      .for('update'),
    marketingPostIds.length
      ? tx
          .select({ r2Key: marketingPostAssets.r2Key })
          .from(marketingPostAssets)
          .where(inArray(marketingPostAssets.postId, marketingPostIds))
          .for('update')
      : Promise.resolve([] as Array<{ r2Key: string }>),
    conversationIds.length
      ? tx
          .select({ media: messages.media })
          .from(messages)
          .where(inArray(messages.conversationId, conversationIds))
          .for('update')
      : Promise.resolve([] as Array<{ media: Record<string, unknown> | null }>),
  ]);

  const keys: Array<string | null | undefined> = [];
  for (const p of photoRows) {
    keys.push(p.r2Key, p.touchedUpR2Key);
  }
  for (const v of videoRows) {
    keys.push(
      v.outputMasterR2Key,
      v.outputPortraitR2Key,
      v.r2Key9x16,
      v.r2Key1x1,
      v.r2KeyWhatsapp,
      v.r2Key16x9Unbranded,
    );
    for (const k of v.sourcePhotos ?? []) keys.push(k);
  }
  for (const imp of importRows) {
    for (const p of imp.payload?.downloadedPhotos ?? []) keys.push(p?.r2Key);
  }
  for (const pr of profileRows) {
    keys.push(pr.avatarR2Key, pr.voiceSampleR2Key);
  }
  for (const ur of userRows) {
    keys.push(ur.brandLogoR2Key);
  }
  for (const mp of userMarketingPosts) {
    keys.push(mp.heroPhotoR2Key, mp.r2Key1x1, mp.r2Key9x16);
  }
  for (const a of assetRows) {
    keys.push(a.r2Key);
  }
  for (const m of messageRows) {
    const r2 =
      m.media && typeof m.media.r2Key === 'string' ? m.media.r2Key : null;
    keys.push(r2);
  }
  return [...new Set(keys.filter((k): k is string => Boolean(k)))];
}

/**
 * Schema-drift guard. Re-reads every inventoried surface keyed by this user
 * (or by IDs collected before delete) and throws if anything remains.
 */
async function assertNoResidualRows(
  tx: Tx,
  userId: string,
  scope: ResidualScope,
): Promise<void> {
  const checks: Array<[string, Promise<unknown[]>]> = [
    [
      'users',
      tx.select({ id: users.id }).from(users).where(eq(users.id, userId)),
    ],
    [
      'agent_profile',
      tx
        .select({ userId: agentProfile.userId })
        .from(agentProfile)
        .where(eq(agentProfile.userId, userId)),
    ],
    [
      'accounts',
      tx
        .select({ userId: accounts.userId })
        .from(accounts)
        .where(eq(accounts.userId, userId)),
    ],
    [
      'sessions',
      tx
        .select({ userId: sessions.userId })
        .from(sessions)
        .where(eq(sessions.userId, userId)),
    ],
    [
      'listings',
      tx
        .select({ id: listings.id })
        .from(listings)
        .where(eq(listings.userId, userId)),
    ],
    [
      'videos',
      tx
        .select({ id: videos.id })
        .from(videos)
        .where(eq(videos.userId, userId)),
    ],
    [
      'conversations',
      tx
        .select({ id: conversations.id })
        .from(conversations)
        .where(eq(conversations.userId, userId)),
    ],
    [
      'leads',
      tx.select({ id: leads.id }).from(leads).where(eq(leads.userId, userId)),
    ],
    [
      'viewings',
      tx
        .select({ id: viewings.id })
        .from(viewings)
        .where(eq(viewings.userId, userId)),
    ],
    [
      'whatsapp_sessions',
      tx
        .select({ userId: whatsappSessions.userId })
        .from(whatsappSessions)
        .where(eq(whatsappSessions.userId, userId)),
    ],
    [
      'listing_events',
      tx
        .select({ id: listingEvents.id })
        .from(listingEvents)
        .where(eq(listingEvents.userId, userId)),
    ],
    [
      'briefing_sends',
      tx
        .select({ id: briefingSends.id })
        .from(briefingSends)
        .where(eq(briefingSends.userId, userId)),
    ],
    [
      'scheduling_settings',
      tx
        .select({ userId: schedulingSettings.userId })
        .from(schedulingSettings)
        .where(eq(schedulingSettings.userId, userId)),
    ],
    [
      'availability_windows',
      tx
        .select({ id: availabilityWindows.id })
        .from(availabilityWindows)
        .where(eq(availabilityWindows.userId, userId)),
    ],
    [
      'listing_imports',
      tx
        .select({ id: listingImports.id })
        .from(listingImports)
        .where(eq(listingImports.userId, userId)),
    ],
    [
      'marketing_posts',
      tx
        .select({ id: marketingPosts.id })
        .from(marketingPosts)
        .where(eq(marketingPosts.userId, userId)),
    ],
    [
      'marketing_events',
      tx
        .select({ id: marketingEvents.id })
        .from(marketingEvents)
        .where(eq(marketingEvents.userId, userId)),
    ],
    [
      'marketing_brand_memory',
      tx
        .select({ userId: marketingBrandMemory.userId })
        .from(marketingBrandMemory)
        .where(eq(marketingBrandMemory.userId, userId)),
    ],
    [
      'marketing_generation_locks',
      tx
        .select({ userId: marketingGenerationLocks.userId })
        .from(marketingGenerationLocks)
        .where(eq(marketingGenerationLocks.userId, userId)),
    ],
    [
      'ops_assistant_threads',
      tx
        .select({ id: opsAssistantThreads.id })
        .from(opsAssistantThreads)
        .where(eq(opsAssistantThreads.userId, userId)),
    ],
    [
      'ops_assistant_messages',
      tx
        .select({ id: opsAssistantMessages.id })
        .from(opsAssistantMessages)
        .where(eq(opsAssistantMessages.userId, userId)),
    ],
    [
      'ops_assistant_tool_calls',
      tx
        .select({ id: opsAssistantToolCalls.id })
        .from(opsAssistantToolCalls)
        .where(eq(opsAssistantToolCalls.userId, userId)),
    ],
    [
      'ops_assistant_feedback',
      tx
        .select({ id: opsAssistantFeedback.id })
        .from(opsAssistantFeedback)
        .where(eq(opsAssistantFeedback.userId, userId)),
    ],
    [
      'assistant_escalations',
      tx
        .select({ id: assistantEscalations.id })
        .from(assistantEscalations)
        .where(eq(assistantEscalations.userId, userId)),
    ],
    // Team tenancy: an owner's org cascades (owner_user_id CASCADE) once its
    // ledger is settled; a member's membership row cascades (user_id CASCADE).
    // Assert both are gone so a RESTRICT/settlement regression fails loudly.
    [
      'organizations',
      tx
        .select({ id: organizations.id })
        .from(organizations)
        .where(eq(organizations.ownerUserId, userId)),
    ],
    [
      'org_members',
      tx
        .select({ id: orgMembers.id })
        .from(orgMembers)
        .where(eq(orgMembers.userId, userId)),
    ],
  ];

  if (scope.listingIds.length > 0) {
    checks.push([
      'listing_photos',
      tx
        .select({ id: listingPhotos.id })
        .from(listingPhotos)
        .where(inArray(listingPhotos.listingId, scope.listingIds)),
    ]);
  }
  if (scope.conversationIds.length > 0) {
    checks.push([
      'messages',
      tx
        .select({ id: messages.id })
        .from(messages)
        .where(inArray(messages.conversationId, scope.conversationIds)),
    ]);
  }
  if (scope.leadIds.length > 0) {
    checks.push([
      'match_scores(lead)',
      tx
        .select({ id: matchScores.id })
        .from(matchScores)
        .where(inArray(matchScores.leadId, scope.leadIds)),
    ]);
  }
  if (scope.videoIds.length > 0) {
    checks.push(
      [
        'job_steps',
        tx
          .select({ id: jobSteps.id })
          .from(jobSteps)
          .where(inArray(jobSteps.videoId, scope.videoIds)),
      ],
      [
        'video_events',
        tx
          .select({ id: videoEvents.id })
          .from(videoEvents)
          .where(inArray(videoEvents.videoId, scope.videoIds)),
      ],
    );
  }
  if (scope.marketingPostIds.length > 0) {
    checks.push([
      'marketing_post_assets',
      tx
        .select({ id: marketingPostAssets.id })
        .from(marketingPostAssets)
        .where(inArray(marketingPostAssets.postId, scope.marketingPostIds)),
    ]);
  }
  if (scope.opsThreadIds.length > 0) {
    checks.push([
      'ops_assistant_messages(thread)',
      tx
        .select({ id: opsAssistantMessages.id })
        .from(opsAssistantMessages)
        .where(inArray(opsAssistantMessages.threadId, scope.opsThreadIds)),
    ]);
  }

  const residual: string[] = [];
  for (const [table, query] of checks) {
    const rows = await query;
    if (rows.length > 0) residual.push(`${table} (${rows.length})`);
  }
  if (residual.length > 0) {
    throw new Error(
      `account deletion left residual rows for ${userId}: ${residual.join(', ')}`,
    );
  }
}

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "../src/client";
import {
  adminAuditLog,
  conversations,
  dataCleanupJobs,
  leads,
  listingEvents,
  listingImports,
  listings,
  marketingBrandMemory,
  marketingEvents,
  marketingGenerationLocks,
  marketingPosts,
  notifications,
  organizations,
  orgInvitations,
  orgMembers,
  users,
  videos,
  viewings,
} from "../src/schema";
import {
  changeMemberRole,
  createOrganization,
  unsafeRemoveMemberForTests as removeMember,
} from "../src/org";
import {
  offboardOrganizationMember,
  reassignAllFromAgent,
  reassignLead,
  reassignListing,
} from "../src/reassign";
import { mergeConversations } from "../src/conversation-merge";
import { mergeLeads } from "../src/lead-merge";
import { lockWorkspaceTransition } from "../src/workspace-scope";

async function seedUser(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ email: `${Math.random().toString(36).slice(2)}@test.local` })
    .returning();
  return u!.id;
}
async function seedListing(
  userId: string,
  orgId: string | null = null,
): Promise<string> {
  const [l] = await db
    .insert(listings)
    .values({
      userId,
      orgId,
      slug: `l-${Math.random().toString(36).slice(2)}`,
      addressFull: "123 Test St",
      status: "active",
    })
    .returning();
  return l!.id;
}
async function seedConversation(
  userId: string,
  buyerJid: string,
  listingId?: string,
  orgId: string | null = null,
): Promise<string> {
  const [c] = await db
    .insert(conversations)
    .values({ userId, orgId, buyerJid, listingId: listingId ?? null })
    .returning();
  return c!.id;
}
async function seedLead(
  userId: string,
  conversationId: string | null,
  buyerJid: string,
  orgId: string | null = null,
): Promise<string> {
  const [l] = await db
    .insert(leads)
    .values({ userId, orgId, conversationId, buyerJid })
    .returning();
  return l!.id;
}
async function seedVideo(
  userId: string,
  orgId: string | null = null,
): Promise<string> {
  const [v] = await db
    .insert(videos)
    .values({ userId, orgId, inputType: "upload" })
    .returning();
  return v!.id;
}

function jid(): string {
  return `${Math.random().toString(36).slice(2)}@s.whatsapp.net`;
}

async function seedTeam() {
  const ownerId = await seedUser();
  const { org } = await createOrganization({
    ownerUserId: ownerId,
    name: "Reassign Team",
  });
  const agentAId = await seedUser();
  const agentBId = await seedUser();
  for (const id of [agentAId, agentBId]) {
    await db
      .insert(orgMembers)
      .values({ orgId: org.id, userId: id, role: "agent" });
    await db.update(users).set({ activeOrgId: org.id }).where(eq(users.id, id));
  }
  return { ownerId, org, agentAId, agentBId };
}

/** Build historical invalid state that production migration 0080 now forbids.
 * LOCAL replica mode is test-fixture-only and cannot leak past this transaction. */
async function forceRemovedMembershipFixture(input: {
  orgId: string;
  userId: string;
}): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql.raw("SET LOCAL session_replication_role = replica"));
    await tx
      .update(orgMembers)
      .set({ status: "removed", updatedAt: new Date() })
      .where(
        and(
          eq(orgMembers.orgId, input.orgId),
          eq(orgMembers.userId, input.userId),
        ),
      );
    await tx
      .update(users)
      .set({ activeOrgId: null })
      .where(
        and(eq(users.id, input.userId), eq(users.activeOrgId, input.orgId)),
      );
  });
}

async function waitUntilBlockedBy(blockerPid: number): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const rows = await db.execute<{ pid: number }>(sql`
      SELECT pid
      FROM pg_stat_activity
      WHERE ${blockerPid} = ANY(pg_blocking_pids(pid))
    `);
    if (rows.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(
    `timed out waiting for a session blocked by pid ${blockerPid}`,
  );
}

async function holdWorkspaceTransition(userId: string) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let acquired!: () => void;
  const ready = new Promise<void>((resolve) => {
    acquired = resolve;
  });
  let identify!: (pid: number) => void;
  const identified = new Promise<number>((resolve) => {
    identify = resolve;
  });
  const done = db.transaction(async (tx) => {
    const [session] = await tx.execute<{ pid: number }>(
      sql`SELECT pg_backend_pid() AS pid`,
    );
    if (!session) throw new Error("failed to identify transition holder");
    await lockWorkspaceTransition(tx, userId);
    identify(session.pid);
    acquired();
    await released;
  });
  const [, blockerPid] = await Promise.all([ready, identified]);
  return { release, done, blockerPid };
}

async function waitForBlockedCount(
  blockerPid: number,
  expected: number,
): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const rows = await db.execute<{ count: number }>(sql`
      SELECT count(*)::int AS count
      FROM pg_stat_activity
      WHERE ${blockerPid} = ANY(pg_blocking_pids(pid))
    `);
    if ((rows[0]?.count ?? 0) >= expected) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(
    `timed out waiting for ${expected} sessions blocked by pid ${blockerPid}`,
  );
}

/**
 * Wait until the real offboarding transaction (not its preliminary fence reap)
 * owns the workspace-transition and user locks and is queued on the
 * organization row held by `blockerPid`. This is the linearization barrier for
 * late Team writes: once observed, their user FK check must wait for the main
 * offboarding transaction.
 */
async function waitForBlockedOffboardingTransaction(
  blockerPid: number,
): Promise<number> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const rows = await db.execute<{ pid: number }>(sql`
      SELECT activity.pid
      FROM pg_stat_activity activity
      WHERE activity.datname = current_database()
        AND ${blockerPid} = ANY(pg_blocking_pids(activity.pid))
        AND activity.query ILIKE '%from "organizations"%for update%'
        AND EXISTS (
          SELECT 1
          FROM pg_locks advisory
          WHERE advisory.pid = activity.pid
            AND advisory.locktype = 'advisory'
            AND advisory.granted
            AND advisory.classid = 72101
        )
    `);
    if (rows[0]?.pid) return rows[0].pid;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(
    `timed out waiting for the offboarding transaction behind pid ${blockerPid}`,
  );
}

async function wipeReassignmentFixtures(): Promise<void> {
  // Ledger first: credit_ledger.org_id is ON DELETE RESTRICT, so org-scoped
  // rows must go before organizations/users. This also runs after the file so
  // the expanded 11-carrier migration fixture cannot leak into another suite.
  await db.delete(adminAuditLog);
  await db.delete(notifications);
  await db.delete(dataCleanupJobs);
  await db.delete(viewings);
  await db.delete(marketingEvents);
  await db.delete(marketingGenerationLocks);
  await db.delete(marketingBrandMemory);
  await db.delete(marketingPosts);
  await db.delete(listingImports);
  await db.delete(leads);
  await db.delete(conversations);
  await db.delete(videos);
  await db.delete(listingEvents);
  await db.delete(listings);
  await db.delete(orgInvitations);
  await db.delete(orgMembers);
  await db.update(users).set({ activeOrgId: null });
  await db.delete(organizations);
  await db.delete(users);
}

describe("reassignment", () => {
  beforeAll(async () => {
    // Active team assignee fence triggers are installed by genesis 0001_init.sql.
    const triggers = await db.execute<{ tgname: string }>(sql`
      SELECT tgname FROM pg_trigger
      WHERE tgname = 'org_members_no_assigned_team_work'
        AND NOT tgisinternal
    `);
    expect(triggers).toHaveLength(1);
  });

  beforeEach(wipeReassignmentFixtures);
  afterAll(wipeReassignmentFixtures);

  it("reassignListing transfers a listing to another member", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    const listingId = await seedListing(agentAId, org.id);

    await reassignListing({ orgId: org.id, listingId, toUserId: agentBId });

    const [l] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, listingId));
    expect(l?.userId).toBe(agentBId);
  });

  it("reassignListing follows the listing with its conversations", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    const listingId = await seedListing(agentAId, org.id);
    const convId = await seedConversation(agentAId, jid(), listingId, org.id);

    await reassignListing({
      orgId: org.id,
      listingId,
      toUserId: agentBId,
    });

    const [c] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, convId));
    expect(c?.userId).toBe(agentBId);
  });

  it("reassignListing rejects a target who is not an active org member", async () => {
    const { org, agentAId } = await seedTeam();
    const outsiderId = await seedUser();
    const listingId = await seedListing(agentAId, org.id);
    await expect(
      reassignListing({ orgId: org.id, listingId, toUserId: outsiderId }),
    ).rejects.toThrow();
  });

  // Historical rows created before atomic offboarding can have a soft-removed
  // source. Repair remains supported; only the destination must be active.
  it("reassignListing repairs a historically soft-removed source", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    const listingId = await seedListing(agentAId, org.id);
    await forceRemovedMembershipFixture({ orgId: org.id, userId: agentAId });

    await reassignListing({ orgId: org.id, listingId, toUserId: agentBId });

    const [l] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, listingId));
    expect(l?.userId).toBe(agentBId);
  });

  it("reassignListing fails closed when a concurrent owner change wins its root CAS", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    const concurrentOwnerId = await seedUser();
    await db
      .insert(orgMembers)
      .values({ orgId: org.id, userId: concurrentOwnerId, role: "agent" });
    const listingId = await seedListing(agentAId, org.id);
    const conversationId = await seedConversation(
      agentAId,
      jid(),
      listingId,
      org.id,
    );
    let releaseConcurrent!: () => void;
    const mayCommit = new Promise<void>((resolve) => {
      releaseConcurrent = resolve;
    });
    let reportLocked!: (pid: number) => void;
    const rootLocked = new Promise<number>((resolve) => {
      reportLocked = resolve;
    });
    const concurrentChange = db.transaction(async (tx) => {
      const pidRows = await tx.execute<{ pid: number }>(
        sql`SELECT pg_backend_pid() AS pid`,
      );
      await tx
        .update(listings)
        .set({ userId: concurrentOwnerId })
        .where(eq(listings.id, listingId));
      reportLocked(pidRows[0]!.pid);
      await mayCommit;
    });

    const blockerPid = await rootLocked;
    const reassignment = reassignListing({
      orgId: org.id,
      listingId,
      toUserId: agentBId,
    }).then(
      (value) => ({ value, error: null }),
      (error: unknown) => ({ value: null, error }),
    );
    await waitUntilBlockedBy(blockerPid);
    releaseConcurrent();
    await concurrentChange;

    const outcome = await reassignment;
    expect(outcome.error).toMatchObject({ code: "reassignment_conflict" });
    const [listing] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, listingId));
    const [conversation] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversationId));
    expect(listing?.userId).toBe(concurrentOwnerId);
    expect(conversation?.userId).toBe(agentAId);
  });

  it("reassignLead repairs a historically soft-removed source", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    const j = jid();
    const convId = await seedConversation(agentAId, j, undefined, org.id);
    const leadId = await seedLead(agentAId, convId, j, org.id);
    await forceRemovedMembershipFixture({ orgId: org.id, userId: agentAId });

    await reassignLead({
      orgId: org.id,
      leadId,
      toUserId: agentBId,
    });

    const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
    const [conv] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, convId));
    expect(lead?.userId).toBe(agentBId);
    expect(conv?.userId).toBe(agentBId);
  });

  it("reassignLead rolls back its pair when a concurrent lead owner change wins", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    const concurrentOwnerId = await seedUser();
    await db
      .insert(orgMembers)
      .values({ orgId: org.id, userId: concurrentOwnerId, role: "agent" });
    const buyerJid = jid();
    const conversationId = await seedConversation(
      agentAId,
      buyerJid,
      undefined,
      org.id,
    );
    const leadId = await seedLead(agentAId, conversationId, buyerJid, org.id);
    let releaseConcurrent!: () => void;
    const mayCommit = new Promise<void>((resolve) => {
      releaseConcurrent = resolve;
    });
    let reportLocked!: (pid: number) => void;
    const rootLocked = new Promise<number>((resolve) => {
      reportLocked = resolve;
    });
    const concurrentChange = db.transaction(async (tx) => {
      const pidRows = await tx.execute<{ pid: number }>(
        sql`SELECT pg_backend_pid() AS pid`,
      );
      await tx
        .update(leads)
        .set({ userId: concurrentOwnerId })
        .where(eq(leads.id, leadId));
      reportLocked(pidRows[0]!.pid);
      await mayCommit;
    });

    const blockerPid = await rootLocked;
    const reassignment = reassignLead({
      orgId: org.id,
      leadId,
      toUserId: agentBId,
    }).then(
      (value) => ({ value, error: null }),
      (error: unknown) => ({ value: null, error }),
    );
    await waitUntilBlockedBy(blockerPid);
    releaseConcurrent();
    await concurrentChange;

    const outcome = await reassignment;
    expect(outcome.error).toMatchObject({ code: "reassignment_conflict" });
    const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
    const [conversation] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversationId));
    expect(lead?.userId).toBe(concurrentOwnerId);
    expect(conversation?.userId).toBe(agentAId);
  });

  it("reassignLead rolls back when its linked conversation changes concurrently", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    const buyerJid = jid();
    const originalConversationId = await seedConversation(
      agentAId,
      buyerJid,
      undefined,
      org.id,
    );
    const replacementConversationId = await seedConversation(
      agentAId,
      jid(),
      undefined,
      org.id,
    );
    const leadId = await seedLead(
      agentAId,
      originalConversationId,
      buyerJid,
      org.id,
    );
    let releaseConcurrent!: () => void;
    const mayCommit = new Promise<void>((resolve) => {
      releaseConcurrent = resolve;
    });
    let reportLocked!: (pid: number) => void;
    const rootLocked = new Promise<number>((resolve) => {
      reportLocked = resolve;
    });
    const concurrentChange = db.transaction(async (tx) => {
      const pidRows = await tx.execute<{ pid: number }>(
        sql`SELECT pg_backend_pid() AS pid`,
      );
      await tx
        .update(leads)
        .set({ conversationId: replacementConversationId })
        .where(eq(leads.id, leadId));
      reportLocked(pidRows[0]!.pid);
      await mayCommit;
    });

    const blockerPid = await rootLocked;
    const reassignment = reassignLead({
      orgId: org.id,
      leadId,
      toUserId: agentBId,
    }).then(
      (value) => ({ value, error: null }),
      (error: unknown) => ({ value: null, error }),
    );
    await waitUntilBlockedBy(blockerPid);
    releaseConcurrent();
    await concurrentChange;

    const outcome = await reassignment;
    expect(outcome.error).toMatchObject({ code: "reassignment_conflict" });
    const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
    const [originalConversation] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, originalConversationId));
    expect(lead).toMatchObject({
      userId: agentAId,
      conversationId: replacementConversationId,
    });
    expect(originalConversation?.userId).toBe(agentAId);
  });

  it("reassignListing ignores a Personal buyer collision when moving Team work", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    const sharedJid = jid();
    const listingId = await seedListing(agentAId, org.id);
    const sourceConvId = await seedConversation(
      agentAId,
      sharedJid,
      listingId,
      org.id,
    );
    // The target's Personal thread is a different immutable scope.
    const targetConvId = await seedConversation(agentBId, sharedJid);

    await reassignListing({
      orgId: org.id,
      listingId,
      toUserId: agentBId,
    });

    const [l] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, listingId));
    expect(l?.userId).toBe(agentBId);
    const [sourceConv] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, sourceConvId));
    const [targetConv] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, targetConvId));
    expect(sourceConv).toMatchObject({ userId: agentBId, orgId: org.id });
    expect(targetConv).toMatchObject({ userId: agentBId, orgId: null });
  });

  it("reassignLead transfers a lead and its conversation", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    const j = jid();
    const convId = await seedConversation(agentAId, j, undefined, org.id);
    const leadId = await seedLead(agentAId, convId, j, org.id);

    await reassignLead({
      orgId: org.id,
      leadId,
      toUserId: agentBId,
    });

    const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
    const [conv] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, convId));
    expect(lead?.userId).toBe(agentBId);
    expect(conv?.userId).toBe(agentBId);
  });

  it("reassignLead ignores Personal buyer collisions when moving a Team pair", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    const sharedJid = jid();
    const convA = await seedConversation(
      agentAId,
      sharedJid,
      undefined,
      org.id,
    );
    const leadA = await seedLead(agentAId, convA, sharedJid, org.id);
    await seedConversation(agentBId, sharedJid);
    await seedLead(agentBId, null, sharedJid);

    await reassignLead({
      orgId: org.id,
      leadId: leadA,
      toUserId: agentBId,
    });

    const [lead] = await db.select().from(leads).where(eq(leads.id, leadA));
    const [conv] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, convA));
    expect(lead).toMatchObject({ userId: agentBId, orgId: org.id });
    expect(conv).toMatchObject({ userId: agentBId, orgId: org.id });
  });

  it("reassignLead ignores a Personal mixed collision and keeps the Team pair together", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    const sharedJid = jid();
    const convA = await seedConversation(
      agentAId,
      sharedJid,
      undefined,
      org.id,
    );
    const leadA = await seedLead(agentAId, convA, sharedJid, org.id);
    await seedConversation(agentBId, sharedJid);

    await reassignLead({
      orgId: org.id,
      leadId: leadA,
      toUserId: agentBId,
    });

    const [lead] = await db.select().from(leads).where(eq(leads.id, leadA));
    const [conv] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, convA));
    expect(lead?.userId).toBe(agentBId);
    expect(conv?.userId).toBe(agentBId);
  });

  it("moves every thread and merged lead of the buyer, whoever held them", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    const phone = jid();
    const listingId = await seedListing(agentAId, org.id);
    const chat = await seedConversation(
      agentAId,
      `web:${randomUUID()}`,
      listingId,
      org.id,
    );
    const whatsapp = await seedConversation(agentAId, phone, undefined, org.id);
    const leadId = await seedLead(agentAId, chat, phone, org.id);
    const aliasThread = await seedConversation(
      agentBId,
      jid(),
      undefined,
      org.id,
    );
    const aliasLead = await seedLead(agentBId, aliasThread, jid(), org.id);
    await db
      .update(leads)
      .set({ mergedIntoLeadId: leadId })
      .where(eq(leads.id, aliasLead));
    const stranger = await seedLead(agentAId, null, jid(), org.id);

    // From the merged lead too: it stands for the same person.
    await reassignLead({ orgId: org.id, leadId: aliasLead, toUserId: agentBId });

    const threads = await db
      .select({ id: conversations.id, userId: conversations.userId })
      .from(conversations);
    for (const id of [chat, whatsapp, aliasThread]) {
      expect(threads.find((t) => t.id === id)?.userId).toBe(agentBId);
    }
    const people = await db
      .select({ id: leads.id, userId: leads.userId })
      .from(leads);
    expect(people.find((l) => l.id === leadId)?.userId).toBe(agentBId);
    expect(people.find((l) => l.id === aliasLead)?.userId).toBe(agentBId);
    expect(people.find((l) => l.id === stranger)?.userId).toBe(agentAId);
  });

  it("reassignLead joins a lead and a thread that had different agents", async () => {
    const { org, agentAId, agentBId, ownerId } = await seedTeam();
    const buyer = jid();
    const thread = await seedConversation(agentAId, buyer, undefined, org.id);
    const leadId = await seedLead(agentBId, thread, buyer, org.id);

    await reassignLead({ orgId: org.id, leadId, toUserId: agentBId });
    const [first] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, thread));
    expect(first?.userId).toBe(agentBId);

    await reassignLead({ orgId: org.id, leadId, toUserId: ownerId });
    const [second] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, thread));
    expect(second?.userId).toBe(ownerId);
  });

  it("reassignListing takes its videos and buyers along, but no buyer of a teammate", async () => {
    const { org, agentAId, agentBId, ownerId } = await seedTeam();
    const listingId = await seedListing(agentAId, org.id);
    const [video] = await db
      .insert(videos)
      .values({
        userId: agentAId,
        orgId: org.id,
        listingId,
        inputType: "upload",
      })
      .returning();
    const mine = jid();
    const thread = await seedConversation(agentAId, mine, listingId, org.id);
    const leadId = await seedLead(agentAId, thread, mine, org.id);
    const theirs = jid();
    const heldThread = await seedConversation(
      ownerId,
      theirs,
      listingId,
      org.id,
    );
    const heldLead = await seedLead(ownerId, heldThread, theirs, org.id);
    const startAt = new Date(Date.now() + 86_400_000);
    const [visit] = await db
      .insert(viewings)
      .values({
        userId: agentAId,
        orgId: org.id,
        listingId,
        conversationId: thread,
        startAt,
        endAt: new Date(startAt.getTime() + 1_800_000),
        status: "confirmed",
        source: "public_page",
      })
      .returning();

    await reassignListing({ orgId: org.id, listingId, toUserId: agentBId });

    const owner = async (
      table: typeof conversations | typeof leads | typeof videos | typeof viewings,
      id: string,
    ) =>
      (
        await db
          .select({ userId: table.userId })
          .from(table)
          .where(eq(table.id, id))
      )[0]?.userId;
    expect(await owner(videos, video!.id)).toBe(agentBId);
    expect(await owner(conversations, thread)).toBe(agentBId);
    expect(await owner(leads, leadId)).toBe(agentBId);
    expect(await owner(conversations, heldThread)).toBe(ownerId);
    expect(await owner(leads, heldLead)).toBe(ownerId);
    expect(await owner(viewings, visit!.id)).toBe(agentAId);
  });

  it("merging a teammate's lead gives the whole buyer to the lead that stays", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    const survivorId = await seedLead(agentAId, null, jid(), org.id);
    const buyer = jid();
    const thread = await seedConversation(agentBId, buyer, undefined, org.id);
    const mergedId = await seedLead(agentBId, thread, buyer, org.id);

    await mergeLeads({ survivorId, mergedId, actorUserId: agentAId });

    const [conversation] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, thread));
    expect(conversation?.userId).toBe(agentAId);
    const [merged] = await db
      .select()
      .from(leads)
      .where(eq(leads.id, mergedId));
    expect(merged?.userId).toBe(agentAId);
  });

  it("joining two threads keeps a teammate's lead on the one that is left", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    const survivorId = await seedConversation(
      agentAId,
      jid(),
      undefined,
      org.id,
    );
    const mergedId = await seedConversation(agentBId, jid(), undefined, org.id);
    const leadId = await seedLead(agentBId, mergedId, jid(), org.id);

    await mergeConversations({ survivorId, mergedId, actorUserId: agentAId });

    const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
    expect(lead).toMatchObject({
      userId: agentBId,
      conversationId: survivorId,
    });
  });

  it("offboarding reports the visits it cancelled", async () => {
    const { org, ownerId, agentAId, agentBId } = await seedTeam();
    const startAt = new Date(Date.now() + 86_400_000);
    const visit = (userId: string) => ({
      userId,
      orgId: org.id,
      startAt,
      endAt: new Date(startAt.getTime() + 1_800_000),
      status: "confirmed" as const,
      source: "public_page" as const,
    });
    const [lost] = await db
      .insert(viewings)
      .values(visit(agentAId))
      .returning();
    await db.insert(viewings).values(visit(agentBId));

    const heard: string[] = [];
    await offboardOrganizationMember({
      orgId: org.id,
      memberUserId: agentAId,
      actorUserId: ownerId,
      targetUserId: agentBId,
      onViewingsCancelled: async (cancelled) => {
        heard.push(...cancelled.map((v) => `${v.id} ${v.userId}`));
      },
    });
    expect(heard).toEqual([`${lost!.id} ${agentBId}`]);
  });

  it("queues the calendars of the visits that stay booked", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    const visit = (days: number, status: "confirmed" | "completed") => {
      const startAt = new Date(Date.now() + days * 86_400_000);
      return {
        userId: agentAId,
        orgId: org.id,
        startAt,
        endAt: new Date(startAt.getTime() + 1_800_000),
        status,
        source: "public_page" as const,
      };
    };
    const [ahead, past] = await db
      .insert(viewings)
      .values([visit(1, "confirmed"), visit(-1, "completed")])
      .returning();
    await reassignAllFromAgent({ orgId: org.id, fromUserId: agentAId, toUserId: agentBId });
    const queued = await db.execute<{ id: string }>(sql`
      SELECT payload->>'viewingId' AS id FROM job_outbox
      WHERE topic = 'calendar-event-sync' AND payload->>'viewingId' IN (${ahead!.id}, ${past!.id})`);
    expect([...queued].map((row) => row.id)).toEqual([ahead!.id]);
  });

  it("reassignAllFromAgent moves every asset from a departing agent", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    const j = jid();
    const listingId = await seedListing(agentAId, org.id);
    const convId = await seedConversation(agentAId, j, listingId, org.id);
    await seedLead(agentAId, convId, j, org.id);
    await seedVideo(agentAId, org.id);

    const moved = await reassignAllFromAgent({
      orgId: org.id,
      fromUserId: agentAId,
      toUserId: agentBId,
    });

    expect(moved.listings).toBe(1);
    expect(moved.conversations).toBe(1);
    expect(moved.leads).toBe(1);
    expect(moved.videos).toBe(1);
    expect(moved.skippedConversations).toBe(0);
    expect(moved.skippedLeads).toBe(0);

    const aListings = await db
      .select()
      .from(listings)
      .where(eq(listings.userId, agentAId));
    expect(aListings).toHaveLength(0);
    const bListings = await db
      .select()
      .from(listings)
      .where(eq(listings.userId, agentBId));
    expect(bListings).toHaveLength(1);
  });

  it("waits on transition locks before taking either reassignment user row lock", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    await seedVideo(agentAId, org.id);
    const transition = await holdWorkspaceTransition(agentAId);
    const reassignment = reassignAllFromAgent({
      orgId: org.id,
      fromUserId: agentAId,
      toUserId: agentBId,
    });

    try {
      await waitUntilBlockedBy(transition.blockerPid);

      // A money settlement can own the transition lock and later need the user
      // FK row. Reassignment must not hold that row while waiting here.
      await db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout = '200ms'`);
        await tx
          .select({ id: users.id })
          .from(users)
          .where(inArray(users.id, [agentAId, agentBId]))
          .orderBy(users.id)
          .for("update");
      });
    } finally {
      transition.release();
      await transition.done;
    }

    await expect(reassignment).resolves.toMatchObject({ videos: 1 });
  });

  it("reassignAllFromAgent discards only a duplicate sample bundle before moving real Team work", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    await db.insert(listings).values({
      userId: agentBId,
      orgId: null,
      slug: `target-sample-${Math.random().toString(36).slice(2)}`,
      addressFull: "Target sample",
      isSample: true,
    });
    const [sourceSample] = await db
      .insert(listings)
      .values({
        userId: agentAId,
        orgId: org.id,
        slug: `source-sample-${Math.random().toString(36).slice(2)}`,
        addressFull: "Source Team sample",
        isSample: true,
      })
      .returning();
    const [sampleVideo] = await db
      .insert(videos)
      .values({
        userId: agentAId,
        orgId: org.id,
        listingId: sourceSample!.id,
        inputType: "upload",
      })
      .returning();
    const realListingId = await seedListing(agentAId, org.id);

    const moved = await reassignAllFromAgent({
      orgId: org.id,
      fromUserId: agentAId,
      toUserId: agentBId,
    });

    expect(moved.listings).toBe(1);
    const [realListing] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, realListingId));
    expect(realListing).toMatchObject({ userId: agentBId, orgId: org.id });
    expect(
      await db.select().from(listings).where(eq(listings.id, sourceSample!.id)),
    ).toHaveLength(0);
    expect(
      await db.select().from(videos).where(eq(videos.id, sampleVideo!.id)),
    ).toHaveLength(0);
  });


  it("reassignAllFromAgent deterministically merges brand memory and discards source generation locks", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    await db.insert(marketingBrandMemory).values({
      userId: agentBId,
      orgId: org.id,
      voiceSummary: "target voice",
      preferredCtas: ["target", "shared"],
      metadata: { target: true, shared: "target" },
    });
    await db.insert(marketingBrandMemory).values({
      userId: agentAId,
      orgId: org.id,
      voiceSummary: "source voice",
      preferredCtas: ["source", "shared"],
      metadata: { source: true, shared: "source" },
    });
    const targetRequestId = `target:${randomUUID()}`;
    const sourceRequestId = `source:${randomUUID()}`;
    await db.insert(marketingGenerationLocks).values([
      { userId: agentBId, orgId: org.id, requestId: targetRequestId },
      { userId: agentAId, orgId: org.id, requestId: sourceRequestId },
    ]);

    await reassignAllFromAgent({
      orgId: org.id,
      fromUserId: agentAId,
      toUserId: agentBId,
    });

    const memories = await db
      .select()
      .from(marketingBrandMemory)
      .where(eq(marketingBrandMemory.orgId, org.id));
    expect(memories).toHaveLength(1);
    expect(memories[0]).toMatchObject({
      userId: agentBId,
      orgId: org.id,
      voiceSummary: "target voice",
      preferredCtas: ["target", "shared", "source"],
      metadata: { target: true, source: true, shared: "source" },
    });
    const locks = await db
      .select()
      .from(marketingGenerationLocks)
      .where(eq(marketingGenerationLocks.orgId, org.id));
    expect(locks).toHaveLength(1);
    expect(locks[0]).toMatchObject({
      userId: agentBId,
      requestId: targetRequestId,
    });
  });

  it("reassignAllFromAgent resolves global viewing overlaps without mutating another workspace", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    const [
      targetTeamPending,
      sourceTeamConfirmed,
      targetPersonalPending,
      sourceCrossScope,
    ] = await db
      .insert(viewings)
      .values([
        {
          userId: agentBId,
          orgId: org.id,
          startAt: new Date("2032-01-01T10:00:00Z"),
          endAt: new Date("2032-01-01T11:00:00Z"),
          status: "pending" as const,
          source: "public_page" as const,
        },
        {
          userId: agentAId,
          orgId: org.id,
          startAt: new Date("2032-01-01T10:00:00Z"),
          endAt: new Date("2032-01-01T11:00:00Z"),
          status: "confirmed" as const,
          source: "whatsapp_ai" as const,
        },
        {
          userId: agentBId,
          orgId: null,
          startAt: new Date("2032-01-01T12:00:00Z"),
          endAt: new Date("2032-01-01T13:00:00Z"),
          status: "pending" as const,
          source: "public_page" as const,
        },
        {
          userId: agentAId,
          orgId: org.id,
          startAt: new Date("2032-01-01T12:00:00Z"),
          endAt: new Date("2032-01-01T13:00:00Z"),
          status: "confirmed" as const,
          source: "whatsapp_ai" as const,
        },
      ])
      .returning();

    await reassignAllFromAgent({
      orgId: org.id,
      fromUserId: agentAId,
      toUserId: agentBId,
    });

    const rows = await db
      .select()
      .from(viewings)
      .where(
        inArray(viewings.id, [
          targetTeamPending!.id,
          sourceTeamConfirmed!.id,
          targetPersonalPending!.id,
          sourceCrossScope!.id,
        ]),
      );
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get(targetTeamPending!.id)).toMatchObject({
      userId: agentBId,
      orgId: org.id,
      status: "cancelled",
    });
    expect(byId.get(sourceTeamConfirmed!.id)).toMatchObject({
      userId: agentBId,
      orgId: org.id,
      status: "confirmed",
    });
    expect(byId.get(targetPersonalPending!.id)).toMatchObject({
      userId: agentBId,
      orgId: null,
      status: "pending",
    });
    expect(byId.get(sourceCrossScope!.id)).toMatchObject({
      userId: agentBId,
      orgId: org.id,
      status: "cancelled",
    });
  });

  it("reassignAllFromAgent ignores Personal buyer collisions", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    const sharedJid = jid();
    const uniqueJid = jid();
    await seedConversation(agentAId, sharedJid, undefined, org.id);
    await seedConversation(agentAId, uniqueJid, undefined, org.id);
    await seedLead(agentAId, null, sharedJid, org.id);
    await seedLead(agentAId, null, uniqueJid, org.id);
    const personalConversationId = await seedConversation(agentBId, sharedJid);
    const personalLeadId = await seedLead(agentBId, null, sharedJid);

    const moved = await reassignAllFromAgent({
      orgId: org.id,
      fromUserId: agentAId,
      toUserId: agentBId,
    });

    expect(moved.conversations).toBe(2);
    expect(moved.leads).toBe(2);
    expect(moved.skippedConversations).toBe(0);
    expect(moved.skippedLeads).toBe(0);

    const [personalConversation] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, personalConversationId));
    const [personalLead] = await db
      .select()
      .from(leads)
      .where(eq(leads.id, personalLeadId));
    expect(personalConversation).toMatchObject({
      userId: agentBId,
      orgId: null,
    });
    expect(personalLead).toMatchObject({ userId: agentBId, orgId: null });
  });

  it("reassignAllFromAgent ignores a Personal conversation collision", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    const sharedJid = jid();
    const uniqueJid = jid();
    await seedConversation(agentAId, sharedJid, undefined, org.id);
    await seedLead(agentAId, null, sharedJid, org.id);
    await seedConversation(agentAId, uniqueJid, undefined, org.id);
    await seedLead(agentAId, null, uniqueJid, org.id);
    await seedConversation(agentBId, sharedJid);

    const moved = await reassignAllFromAgent({
      orgId: org.id,
      fromUserId: agentAId,
      toUserId: agentBId,
    });

    expect(moved.conversations).toBe(2);
    expect(moved.leads).toBe(2);
    expect(moved.skippedConversations).toBe(0);
    expect(moved.skippedLeads).toBe(0);
  });

  it("reassignAllFromAgent ignores a Personal lead collision", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    const sharedJid = jid();
    await seedConversation(agentAId, sharedJid, undefined, org.id);
    await seedLead(agentAId, null, sharedJid, org.id);
    await seedLead(agentBId, null, sharedJid);

    const moved = await reassignAllFromAgent({
      orgId: org.id,
      fromUserId: agentAId,
      toUserId: agentBId,
    });

    expect(moved.conversations).toBe(1);
    expect(moved.leads).toBe(1);
    expect(moved.skippedConversations).toBe(0);
    expect(moved.skippedLeads).toBe(0);
  });

  it("reassignAllFromAgent refuses a self-reassign", async () => {
    const { org, agentAId } = await seedTeam();
    await expect(
      reassignAllFromAgent({
        orgId: org.id,
        fromUserId: agentAId,
        toUserId: agentAId,
      }),
    ).rejects.toThrow();
  });

  it("offboarding atomically reassigns Team work, removes membership, and clears active org", async () => {
    const { ownerId, org, agentAId } = await seedTeam();
    const listingId = await seedListing(agentAId, org.id);

    await offboardOrganizationMember({
      orgId: org.id,
      memberUserId: agentAId,
      actorUserId: ownerId,
      targetUserId: ownerId,
    });

    const [listing] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, listingId));
    const [membership] = await db
      .select()
      .from(orgMembers)
      .where(
        and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agentAId)),
      );
    const [agent] = await db.select().from(users).where(eq(users.id, agentAId));
    expect(listing?.userId).toBe(ownerId);
    expect(membership?.status).toBe("removed");
    expect(agent?.activeOrgId).toBeNull();

    const jobs = await db
      .select()
      .from(dataCleanupJobs)
      .where(eq(dataCleanupJobs.userIdSnapshot, agentAId));
    const ownerNotifications = await db
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, ownerId),
          eq(notifications.orgId, org.id),
          eq(notifications.kind, "member_left"),
        ),
      );
    const auditRows = await db
      .select()
      .from(adminAuditLog)
      .where(
        and(
          eq(adminAuditLog.action, "org.member.offboard"),
          eq(adminAuditLog.targetId, agentAId),
        ),
      );
    // No Stripe seat_reconcile cleanup job in OSS.
    expect(jobs).toHaveLength(0);
    expect(ownerNotifications).toHaveLength(1);
    expect(ownerNotifications[0]?.data).toMatchObject({
      name: expect.any(String),
    });
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0]?.metadata).toMatchObject({
      scope: "organization",
      orgId: org.id,
      memberUserId: agentAId,
      targetUserId: ownerId,
    });

    await expect(
      offboardOrganizationMember({
        orgId: org.id,
        memberUserId: agentAId,
        actorUserId: ownerId,
        targetUserId: ownerId,
      }),
    ).rejects.toMatchObject({ code: "not_a_member" });
    expect(
      await db
        .select()
        .from(dataCleanupJobs)
        .where(eq(dataCleanupJobs.userIdSnapshot, agentAId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(notifications)
        .where(
          and(
            eq(notifications.userId, ownerId),
            eq(notifications.orgId, org.id),
            eq(notifications.kind, "member_left"),
          ),
        ),
    ).toHaveLength(1);
    expect(
      await db
        .select()
        .from(adminAuditLog)
        .where(
          and(
            eq(adminAuditLog.action, "org.member.offboard"),
            eq(adminAuditLog.targetId, agentAId),
          ),
        ),
    ).toHaveLength(1);
  });

  it("rejects a read-only viewer as an offboarding reassignment target", async () => {
    const { ownerId, org, agentAId, agentBId } = await seedTeam();
    await changeMemberRole({ orgId: org.id, userId: agentBId, role: "viewer", actorUserId: ownerId });
    const listingId = await seedListing(agentAId, org.id);

    await expect(
      offboardOrganizationMember({
        orgId: org.id,
        memberUserId: agentAId,
        actorUserId: ownerId,
        targetUserId: agentBId,
      }),
    ).rejects.toMatchObject({ code: "viewer_read_only" });

    const [listing] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, listingId));
    const [membership] = await db
      .select({ status: orgMembers.status })
      .from(orgMembers)
      .where(
        and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agentAId)),
      );
    expect(listing?.userId).toBe(agentAId);
    expect(membership?.status).toBe("active");
  });

  it("blocks demotion to viewer while assigned Team work remains", async () => {
    const { ownerId, org, agentAId } = await seedTeam();
    await seedListing(agentAId, org.id);

    await expect(
      changeMemberRole({ orgId: org.id, userId: agentAId, role: "viewer", actorUserId: ownerId }),
    ).rejects.toMatchObject({ code: "active_team_work" });

    const [membership] = await db
      .select({ role: orgMembers.role })
      .from(orgMembers)
      .where(
        and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agentAId)),
      );
    expect(membership?.role).toBe("agent");
  });

  it("the database fence rejects direct Team assignment to a viewer", async () => {
    const { ownerId, org, agentAId } = await seedTeam();
    await changeMemberRole({ orgId: org.id, userId: agentAId, role: "viewer", actorUserId: ownerId });

    await expect(seedListing(agentAId, org.id)).rejects.toMatchObject({
      cause: {
        code: "23514",
        constraint_name: "active_team_assignee_required",
      },
    });
  });

  it("serializes reassignment against target demotion so exactly one can commit", async () => {
    const { ownerId, org, agentAId, agentBId } = await seedTeam();
    const listingId = await seedListing(agentAId, org.id);
    const held = await holdWorkspaceTransition(agentBId);

    const reassignment = reassignAllFromAgent({
      orgId: org.id,
      fromUserId: agentAId,
      toUserId: agentBId,
    });
    const demotion = changeMemberRole({
      orgId: org.id,
      userId: agentBId,
      role: "viewer",
      actorUserId: ownerId,
    });
    await waitForBlockedCount(held.blockerPid, 2);
    held.release();

    const [reassigned, demoted] = await Promise.allSettled([
      reassignment,
      demotion,
    ]);
    await held.done;
    expect(
      [reassigned, demoted].filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    const rejected =
      reassigned.status === "rejected"
        ? reassigned.reason
        : demoted.status === "rejected"
          ? demoted.reason
          : null;
    expect(rejected).toMatchObject({
      code: expect.stringMatching(/^(viewer_read_only|active_team_work)$/),
    });

    const [listing] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, listingId));
    const [targetMembership] = await db
      .select({ role: orgMembers.role })
      .from(orgMembers)
      .where(
        and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agentBId)),
      );
    if (listing?.userId === agentBId) {
      expect(targetMembership?.role).toBe("agent");
    } else {
      expect(listing?.userId).toBe(agentAId);
      expect(targetMembership?.role).toBe("viewer");
    }
  });


  it("offboarding rollback leaves no durable side effects when reassignment is required", async () => {
    const { ownerId, org, agentAId } = await seedTeam();
    await seedListing(agentAId, org.id);

    await expect(
      offboardOrganizationMember({
        orgId: org.id,
        memberUserId: agentAId,
        actorUserId: ownerId,
      }),
    ).rejects.toMatchObject({ code: "reassignment_required" });

    const [membership] = await db
      .select()
      .from(orgMembers)
      .where(
        and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agentAId)),
      );
    expect(membership?.status).toBe("active");
    expect(
      await db
        .select()
        .from(dataCleanupJobs)
        .where(eq(dataCleanupJobs.userIdSnapshot, agentAId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(notifications)
        .where(
          and(
            eq(notifications.orgId, org.id),
            eq(notifications.kind, "member_left"),
          ),
        ),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(adminAuditLog)
        .where(
          and(
            eq(adminAuditLog.action, "org.member.offboard"),
            eq(adminAuditLog.targetId, agentAId),
          ),
        ),
    ).toHaveLength(0);
  });

  it("hasAssignedTeamWork inventory includes marketing_generation_locks like the removal trigger", async () => {
    // Aligns TS inventory with enforce_no_assigned_team_work_on_member_removal
    // (migration 0080): a Team generation lock alone requires a reassignment
    // target, is disposed during reassignment, and never soft-removes while
    // the lease remains.
    const { ownerId, org, agentAId } = await seedTeam();
    await db.insert(marketingGenerationLocks).values({
      userId: agentAId,
      orgId: org.id,
      requestId: `lock-only:${randomUUID()}`,
    });

    await expect(
      offboardOrganizationMember({
        orgId: org.id,
        memberUserId: agentAId,
        actorUserId: ownerId,
      }),
    ).rejects.toMatchObject({ code: "reassignment_required" });

    const [stillActive] = await db
      .select({ status: orgMembers.status })
      .from(orgMembers)
      .where(
        and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agentAId)),
      );
    expect(stillActive?.status).toBe("active");
    expect(
      await db
        .select()
        .from(marketingGenerationLocks)
        .where(
          and(
            eq(marketingGenerationLocks.orgId, org.id),
            eq(marketingGenerationLocks.userId, agentAId),
          ),
        ),
    ).toHaveLength(1);

    await offboardOrganizationMember({
      orgId: org.id,
      memberUserId: agentAId,
      actorUserId: ownerId,
      targetUserId: ownerId,
    });

    const [removed] = await db
      .select({ status: orgMembers.status })
      .from(orgMembers)
      .where(
        and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agentAId)),
      );
    expect(removed?.status).toBe("removed");
    expect(
      await db
        .select()
        .from(marketingGenerationLocks)
        .where(
          and(
            eq(marketingGenerationLocks.orgId, org.id),
            eq(marketingGenerationLocks.userId, agentAId),
          ),
        ),
    ).toHaveLength(0);
  });

  async function snapshotMemberTeamWork(userId: string, orgId: string) {
    const [listingRows, conversationRows, leadRows, videoRows] =
      await Promise.all([
        db
          .select({
            id: listings.id,
            userId: listings.userId,
            orgId: listings.orgId,
          })
          .from(listings)
          .where(and(eq(listings.userId, userId), eq(listings.orgId, orgId))),
        db
          .select({
            id: conversations.id,
            userId: conversations.userId,
            orgId: conversations.orgId,
            buyerJid: conversations.buyerJid,
          })
          .from(conversations)
          .where(
            and(
              eq(conversations.userId, userId),
              eq(conversations.orgId, orgId),
            ),
          ),
        db
          .select({
            id: leads.id,
            userId: leads.userId,
            orgId: leads.orgId,
            buyerJid: leads.buyerJid,
          })
          .from(leads)
          .where(and(eq(leads.userId, userId), eq(leads.orgId, orgId))),
        db
          .select({ id: videos.id, userId: videos.userId, orgId: videos.orgId })
          .from(videos)
          .where(and(eq(videos.userId, userId), eq(videos.orgId, orgId))),
      ]);
    return {
      listings: listingRows,
      conversations: conversationRows,
      leads: leadRows,
      videos: videoRows,
    };
  }

  it("keeps Team buyer uniqueness active while exercising collision semantics (LIFE-01)", async () => {
    const { ownerId, org, agentAId } = await seedTeam();
    const sharedJid = jid();
    await seedConversation(agentAId, sharedJid, undefined, org.id);
    await seedLead(agentAId, null, sharedJid, org.id);

    await expect(
      db.insert(conversations).values({
        userId: ownerId,
        orgId: org.id,
        buyerJid: sharedJid,
      }),
    ).rejects.toMatchObject({ cause: { code: "23505" } });
    await expect(
      db.insert(leads).values({
        userId: ownerId,
        orgId: org.id,
        conversationId: null,
        buyerJid: sharedJid,
      }),
    ).rejects.toMatchObject({ cause: { code: "23505" } });

    const indexes = await db.execute<{ indexname: string; valid: boolean }>(sql`
      SELECT indexname, i.indisvalid AS valid
      FROM pg_indexes x
      JOIN pg_class c ON c.relname = x.indexname
      JOIN pg_index i ON i.indexrelid = c.oid
      WHERE x.schemaname = 'public'
        AND x.indexname IN ('conversations_org_buyer_unique', 'leads_org_buyer_unique')
      ORDER BY indexname
    `);
    expect(indexes).toEqual([
      { indexname: "conversations_org_buyer_unique", valid: true },
      { indexname: "leads_org_buyer_unique", valid: true },
    ]);
  });

  it("moves Team rows and never touches Personal rows (LIFE-01 / LIFE-02)", async () => {
    const { ownerId, org, agentAId } = await seedTeam();
    const teamListingId = await seedListing(agentAId, org.id);
    const personalListingId = await seedListing(agentAId, null);
    const teamVideoId = await seedVideo(agentAId, org.id);
    const personalVideoId = await seedVideo(agentAId, null);

    const result = await offboardOrganizationMember({
      orgId: org.id,
      memberUserId: agentAId,
      actorUserId: ownerId,
      targetUserId: ownerId,
    });

    expect(result.reassigned?.listings).toBeGreaterThan(0);
    expect(result.reassigned?.videos).toBeGreaterThan(0);

    const [teamListing] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, teamListingId));
    const [personalListing] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, personalListingId));
    const [teamVideo] = await db
      .select()
      .from(videos)
      .where(eq(videos.id, teamVideoId));
    const [personalVideo] = await db
      .select()
      .from(videos)
      .where(eq(videos.id, personalVideoId));
    expect(teamListing).toMatchObject({ userId: ownerId, orgId: org.id });
    expect(personalListing).toMatchObject({ userId: agentAId, orgId: null });
    expect(teamVideo).toMatchObject({ userId: ownerId, orgId: org.id });
    expect(personalVideo).toMatchObject({ userId: agentAId, orgId: null });
  });

  it("self-leave defaults reassignment to the owner and keeps Personal work (LIFE-02)", async () => {
    const { ownerId, org, agentAId } = await seedTeam();
    const teamListingId = await seedListing(agentAId, org.id);
    const personalListingId = await seedListing(agentAId, null);

    const result = await offboardOrganizationMember({
      orgId: org.id,
      memberUserId: agentAId,
      actorUserId: agentAId,
    });

    expect(result.reassigned?.listings).toBe(1);
    const [teamListing] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, teamListingId));
    const [personalListing] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, personalListingId));
    const [membership] = await db
      .select({ status: orgMembers.status })
      .from(orgMembers)
      .where(
        and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agentAId)),
      );
    const [agent] = await db
      .select({ activeOrgId: users.activeOrgId })
      .from(users)
      .where(eq(users.id, agentAId));
    expect(teamListing).toMatchObject({ userId: ownerId, orgId: org.id });
    expect(personalListing).toMatchObject({ userId: agentAId, orgId: null });
    expect(membership?.status).toBe("removed");
    expect(agent?.activeOrgId).toBeNull();
  });

  it("rejects non-manager actors who attempt to offboard another member", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    await seedListing(agentAId, org.id);

    await expect(
      offboardOrganizationMember({
        orgId: org.id,
        memberUserId: agentAId,
        actorUserId: agentBId,
        targetUserId: agentBId,
      }),
    ).rejects.toMatchObject({ code: "forbidden" });

    const [membership] = await db
      .select({ status: orgMembers.status })
      .from(orgMembers)
      .where(
        and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agentAId)),
      );
    expect(membership?.status).toBe("active");
  });

  it("allows a manager (non-owner) to offboard an agent atomically", async () => {
    const { ownerId, org, agentAId, agentBId } = await seedTeam();
    await db
      .update(orgMembers)
      .set({ role: "manager" })
      .where(
        and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agentBId)),
      );
    const teamListingId = await seedListing(agentAId, org.id);

    await offboardOrganizationMember({
      orgId: org.id,
      memberUserId: agentAId,
      actorUserId: agentBId,
      targetUserId: ownerId,
    });

    const [listing] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, teamListingId));
    const [membership] = await db
      .select({ status: orgMembers.status })
      .from(orgMembers)
      .where(
        and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agentAId)),
      );
    expect(listing?.userId).toBe(ownerId);
    expect(membership?.status).toBe("removed");
  });

  // M1 parity: changeMemberRole already makes demoting a peer manager an
  // owner-only power. Removal is strictly more destructive than demotion, so
  // the same rule has to hold here or a manager can simply delete every peer.
  it("rejects a non-owner manager removing a peer manager", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    await db
      .update(orgMembers)
      .set({ role: "manager" })
      .where(
        and(
          eq(orgMembers.orgId, org.id),
          inArray(orgMembers.userId, [agentAId, agentBId]),
        ),
      );

    await expect(
      offboardOrganizationMember({
        orgId: org.id,
        memberUserId: agentAId,
        actorUserId: agentBId,
      }),
    ).rejects.toMatchObject({ code: "owner_only" });

    const [membership] = await db
      .select({ status: orgMembers.status })
      .from(orgMembers)
      .where(
        and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agentAId)),
      );
    expect(membership?.status).toBe("active");
  });

  it("still lets the owner remove a manager", async () => {
    const { ownerId, org, agentAId } = await seedTeam();
    await db
      .update(orgMembers)
      .set({ role: "manager" })
      .where(
        and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agentAId)),
      );

    await offboardOrganizationMember({
      orgId: org.id,
      memberUserId: agentAId,
      actorUserId: ownerId,
    });

    const [membership] = await db
      .select({ status: orgMembers.status })
      .from(orgMembers)
      .where(
        and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agentAId)),
      );
    expect(membership?.status).toBe("removed");
  });

  it("still lets a manager leave the organization on their own", async () => {
    const { org, agentAId } = await seedTeam();
    await db
      .update(orgMembers)
      .set({ role: "manager" })
      .where(
        and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agentAId)),
      );

    await offboardOrganizationMember({
      orgId: org.id,
      memberUserId: agentAId,
      actorUserId: agentAId,
    });

    const [membership] = await db
      .select({ status: orgMembers.status })
      .from(orgMembers)
      .where(
        and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agentAId)),
      );
    expect(membership?.status).toBe("removed");
  });

  it("serializes concurrent offboarding so exactly one attempt commits", async () => {
    const { ownerId, org, agentAId, agentBId } = await seedTeam();
    await seedListing(agentAId, org.id);

    const [first, second] = await Promise.all([
      offboardOrganizationMember({
        orgId: org.id,
        memberUserId: agentAId,
        actorUserId: ownerId,
        targetUserId: ownerId,
      }).then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      ),
      offboardOrganizationMember({
        orgId: org.id,
        memberUserId: agentAId,
        actorUserId: ownerId,
        targetUserId: agentBId,
      }).then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      ),
    ]);

    expect([first.ok, second.ok].filter(Boolean)).toHaveLength(1);
    const failed = first.ok ? second : first;
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error).toMatchObject({ code: "not_a_member" });
    }
    const [membership] = await db
      .select({ status: orgMembers.status })
      .from(orgMembers)
      .where(
        and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agentAId)),
      );
    expect(membership?.status).toBe("removed");
    expect(
      await db
        .select()
        .from(dataCleanupJobs)
        .where(eq(dataCleanupJobs.userIdSnapshot, agentAId)),
    ).toHaveLength(0);
  });

  it("the write fence rejects Team assignments to removed members but permits Personal work", async () => {
    const { org, agentAId } = await seedTeam();
    await removeMember({ orgId: org.id, userId: agentAId });

    await expect(seedListing(agentAId, org.id)).rejects.toMatchObject({
      cause: {
        code: "23514",
        constraint_name: "active_team_assignee_required",
      },
    });
    await expect(seedListing(agentAId, null)).resolves.toEqual(
      expect.any(String),
    );
  });

  it("the membership fence rejects direct delete and key changes while Team work remains", async () => {
    const { org, agentAId } = await seedTeam();
    await seedListing(agentAId, org.id);
    const outsiderId = await seedUser();
    const secondOwnerId = await seedUser();
    const { org: secondOrg } = await createOrganization({
      ownerUserId: secondOwnerId,
      name: "Membership Fence Destination",
    });
    const membershipWhere = and(
      eq(orgMembers.orgId, org.id),
      eq(orgMembers.userId, agentAId),
    );
    const expectedFence = {
      cause: {
        code: "23514",
        constraint_name: "team_membership_has_assigned_work",
      },
    };

    await expect(
      db.delete(orgMembers).where(membershipWhere),
    ).rejects.toMatchObject(expectedFence);
    await expect(
      db.update(orgMembers).set({ userId: outsiderId }).where(membershipWhere),
    ).rejects.toMatchObject(expectedFence);
    await expect(
      db.update(orgMembers).set({ orgId: secondOrg.id }).where(membershipWhere),
    ).rejects.toMatchObject(expectedFence);

    const [membership] = await db
      .select({
        orgId: orgMembers.orgId,
        userId: orgMembers.userId,
        status: orgMembers.status,
      })
      .from(orgMembers)
      .where(membershipWhere);
    expect(membership).toEqual({
      orgId: org.id,
      userId: agentAId,
      status: "active",
    });
  });

  it("the write fence cannot be bypassed by hostile pg_temp shadow tables", async () => {
    const { org, agentAId } = await seedTeam();
    await removeMember({ orgId: org.id, userId: agentAId });

    await expect(
      db.transaction(async (tx) => {
        await tx.execute(
          sql.raw(
            "CREATE TEMP TABLE users (id uuid PRIMARY KEY) ON COMMIT DROP",
          ),
        );
        await tx.execute(
          sql.raw(
            "CREATE TEMP TABLE org_members (org_id uuid, user_id uuid, status text) ON COMMIT DROP",
          ),
        );
        await tx.execute(
          sql`INSERT INTO users (id) VALUES (${agentAId}::uuid)`,
        );
        await tx.execute(sql`
          INSERT INTO org_members (org_id, user_id, status)
          VALUES (${org.id}::uuid, ${agentAId}::uuid, 'active')
        `);
        await tx.execute(sql.raw("SET LOCAL search_path = pg_temp, public"));
        await tx.execute(sql`
          INSERT INTO public.listings (user_id, org_id, slug, address_full, status)
          VALUES (${agentAId}::uuid, ${org.id}::uuid, ${`shadow-${randomUUID()}`}, 'Shadow bypass', 'active')
        `);
      }),
    ).rejects.toMatchObject({
      cause: {
        code: "23514",
        constraint_name: "active_team_assignee_required",
      },
    });
  });

  it("offboarding wins when its main transaction is queued before a late Team write", async () => {
    const { ownerId, org, agentAId } = await seedTeam();
    let releaseBlocker!: () => void;
    const mayCommit = new Promise<void>((resolve) => {
      releaseBlocker = resolve;
    });
    let reportLocked!: (pid: number) => void;
    const organizationLocked = new Promise<number>((resolve) => {
      reportLocked = resolve;
    });
    const blocker = db.transaction(async (tx) => {
      const pidRows = await tx.execute<{ pid: number }>(
        sql`SELECT pg_backend_pid() AS pid`,
      );
      const pid = pidRows[0]?.pid;
      if (!pid) throw new Error("failed to resolve blocker pid");
      await tx.execute(
        sql`SELECT id FROM organizations WHERE id = ${org.id}::uuid FOR UPDATE`,
      );
      reportLocked(pid);
      await mayCommit;
    });
    const blockerPid = await organizationLocked;
    const offboarding = offboardOrganizationMember({
      orgId: org.id,
      memberUserId: agentAId,
      actorUserId: ownerId,
    });
    const offboardingPid =
      await waitForBlockedOffboardingTransaction(blockerPid);
    const lateWriter = seedListing(agentAId, org.id).then(
      (id) => ({ id, error: null }),
      (error: unknown) => ({ id: null, error }),
    );
    await waitUntilBlockedBy(offboardingPid);
    releaseBlocker();
    await blocker;
    await offboarding;

    const writerOutcome = await lateWriter;
    expect(writerOutcome.error).toMatchObject({
      cause: {
        code: "23514",
        constraint_name: "active_team_assignee_required",
      },
    });
    expect(
      await db
        .select()
        .from(listings)
        .where(and(eq(listings.orgId, org.id), eq(listings.userId, agentAId))),
    ).toHaveLength(0);
  });

  it("a Team write that commits before offboarding safely requires reassignment", async () => {
    const { ownerId, org, agentAId } = await seedTeam();
    const heldTransition = await holdWorkspaceTransition(agentAId);
    const offboarding = offboardOrganizationMember({
      orgId: org.id,
      memberUserId: agentAId,
      actorUserId: ownerId,
    }).then(
      (value) => ({ value, error: null }),
      (error: unknown) => ({ value: null, error }),
    );

    // The preliminary reap is still behind the canonical transition lock, so
    // the writer deterministically commits before the main offboarding tx can
    // start. Offboarding must then preserve both membership and inventory.
    await waitUntilBlockedBy(heldTransition.blockerPid);
    const listingId = await seedListing(agentAId, org.id);
    heldTransition.release();
    await heldTransition.done;

    const outcome = await offboarding;
    expect(outcome.value).toBeNull();
    expect(outcome.error).toMatchObject({ code: "reassignment_required" });
    expect(
      await db
        .select({ id: listings.id })
        .from(listings)
        .where(eq(listings.id, listingId)),
    ).toEqual([{ id: listingId }]);
    expect(
      await db
        .select({ status: orgMembers.status })
        .from(orgMembers)
        .where(
          and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agentAId)),
        ),
    ).toEqual([{ status: "active" }]);
  });

  it("reassignAllFromAgent rechecks target membership after a concurrent removal wins", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    const listingId = await seedListing(agentAId, org.id);
    let releaseRemoval!: () => void;
    const mayCommit = new Promise<void>((resolve) => {
      releaseRemoval = resolve;
    });
    let reportLocked!: (pid: number) => void;
    const targetRemovalLocked = new Promise<number>((resolve) => {
      reportLocked = resolve;
    });

    const targetRemoval = db.transaction(async (tx) => {
      const pidRows = await tx.execute<{ pid: number }>(
        sql`SELECT pg_backend_pid() AS pid`,
      );
      const pid = pidRows[0]?.pid;
      if (!pid) throw new Error("failed to resolve target removal pid");
      await tx.execute(
        sql`SELECT id FROM users WHERE id = ${agentBId}::uuid FOR UPDATE`,
      );
      await tx
        .update(orgMembers)
        .set({ status: "removed" })
        .where(
          and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agentBId)),
        );
      reportLocked(pid);
      await mayCommit;
    });

    const blockerPid = await targetRemovalLocked;
    const reassignment = reassignAllFromAgent({
      orgId: org.id,
      fromUserId: agentAId,
      toUserId: agentBId,
    }).then(
      (value) => ({ value, error: null }),
      (error: unknown) => ({ value: null, error }),
    );
    await waitUntilBlockedBy(blockerPid);
    releaseRemoval();
    await targetRemoval;

    const outcome = await reassignment;
    expect(outcome.error).toMatchObject({ code: "not_a_member" });
    const [listing] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, listingId));
    expect(listing?.userId).toBe(agentAId);
  });

  // A removed source remains reassignable because the Team row's immutable
  // org_id — not current or historical membership — is the ownership proof.
  it("reassignAllFromAgent still reassigns a removed source who is active nowhere else", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    await seedListing(agentAId, org.id);
    await forceRemovedMembershipFixture({ orgId: org.id, userId: agentAId }); // historical invalid fixture

    const moved = await reassignAllFromAgent({
      orgId: org.id,
      fromUserId: agentAId,
      toUserId: agentBId,
    });
    expect(moved.listings).toBe(1);
  });

  it("reassignAllFromAgent never moves Personal or another organization records through historical membership", async () => {
    const {
      org: orgA,
      agentAId: sourceId,
      agentBId: targetId,
    } = await seedTeam();

    const orgAIds = {
      listing: await seedListing(sourceId, orgA.id),
      conversation: await seedConversation(sourceId, jid(), undefined, orgA.id),
      lead: await seedLead(sourceId, null, jid(), orgA.id),
      video: await seedVideo(sourceId, orgA.id),
    };

    await forceRemovedMembershipFixture({ orgId: orgA.id, userId: sourceId });

    const personalIds = {
      listing: await seedListing(sourceId),
      conversation: await seedConversation(sourceId, jid()),
      lead: await seedLead(sourceId, null, jid()),
      video: await seedVideo(sourceId),
    };

    const orgBOwnerId = await seedUser();
    const { org: orgB } = await createOrganization({
      ownerUserId: orgBOwnerId,
      name: "Historical Team",
    });
    await db
      .insert(orgMembers)
      .values({ orgId: orgB.id, userId: sourceId, role: "agent" });
    await db
      .update(users)
      .set({ activeOrgId: orgB.id })
      .where(eq(users.id, sourceId));

    const orgBIds = {
      listing: await seedListing(sourceId, orgB.id),
      conversation: await seedConversation(sourceId, jid(), undefined, orgB.id),
      lead: await seedLead(sourceId, null, jid(), orgB.id),
      video: await seedVideo(sourceId, orgB.id),
    };

    // The source now has historical membership in both organizations and is
    // active in neither. Membership history must not become ownership proof.
    await forceRemovedMembershipFixture({ orgId: orgB.id, userId: sourceId });

    const moved = await reassignAllFromAgent({
      orgId: orgA.id,
      fromUserId: sourceId,
      toUserId: targetId,
    });

    expect(moved).toMatchObject({
      listings: 1,
      conversations: 1,
      leads: 1,
      videos: 1,
    });

    for (const [table, ids] of [
      [listings, [orgAIds.listing, personalIds.listing, orgBIds.listing]],
      [
        conversations,
        [orgAIds.conversation, personalIds.conversation, orgBIds.conversation],
      ],
      [leads, [orgAIds.lead, personalIds.lead, orgBIds.lead]],
      [videos, [orgAIds.video, personalIds.video, orgBIds.video]],
    ] as const) {
      const rows = await db
        .select({ id: table.id, userId: table.userId, orgId: table.orgId })
        .from(table)
        .where(inArray(table.id, ids));
      const byId = new Map(rows.map((row) => [row.id, row]));

      expect(byId.get(ids[0])).toMatchObject({
        userId: targetId,
        orgId: orgA.id,
      });
      expect(byId.get(ids[1])).toMatchObject({ userId: sourceId, orgId: null });
      expect(byId.get(ids[2])).toMatchObject({
        userId: sourceId,
        orgId: orgB.id,
      });
    }
  });

  it("reassignAllFromAgent uses record scope even when the source is active elsewhere", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    const orgAListingId = await seedListing(agentAId, org.id);
    await forceRemovedMembershipFixture({ orgId: org.id, userId: agentAId }); // historical invalid fixture
    const owner2 = await seedUser();
    const { org: org2 } = await createOrganization({
      ownerUserId: owner2,
      name: "Other Team",
    });
    await db
      .insert(orgMembers)
      .values({ orgId: org2.id, userId: agentAId, role: "agent" });
    await db
      .update(users)
      .set({ activeOrgId: org2.id })
      .where(eq(users.id, agentAId));
    const orgBListingId = await seedListing(agentAId, org2.id);

    const moved = await reassignAllFromAgent({
      orgId: org.id,
      fromUserId: agentAId,
      toUserId: agentBId,
    });

    expect(moved.listings).toBe(1);
    const [orgAListing] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, orgAListingId));
    const [orgBListing] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, orgBListingId));
    expect(orgAListing).toMatchObject({ userId: agentBId, orgId: org.id });
    expect(orgBListing).toMatchObject({ userId: agentAId, orgId: org2.id });
  });

  it("reassignListing uses listing scope even when the source is active elsewhere", async () => {
    const { org, agentAId, agentBId } = await seedTeam();
    const listingId = await seedListing(agentAId, org.id);
    await forceRemovedMembershipFixture({ orgId: org.id, userId: agentAId });
    const owner2 = await seedUser();
    const { org: org2 } = await createOrganization({
      ownerUserId: owner2,
      name: "Other Team",
    });
    await db
      .insert(orgMembers)
      .values({ orgId: org2.id, userId: agentAId, role: "agent" });
    await db
      .update(users)
      .set({ activeOrgId: org2.id })
      .where(eq(users.id, agentAId));

    await reassignListing({ orgId: org.id, listingId, toUserId: agentBId });

    const [listing] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, listingId));
    expect(listing).toMatchObject({ userId: agentBId, orgId: org.id });
  });
});

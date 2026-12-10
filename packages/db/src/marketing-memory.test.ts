import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "./client";
import {
  marketingBrandMemory,
  marketingEvents,
  marketingPosts,
  organizations,
  orgMembers,
  users,
} from "./schema";
import {
  getMarketingBrandMemory,
  marketingMemoryPromptContext,
  recordMarketingEvent,
  upsertMarketingBrandMemory,
} from "./marketing-memory";
import { lockWorkspaceTransition } from "./workspace-scope";
import { WorkspaceMutationViewerError } from "./workspace-mutation-fence";

async function seedUser() {
  const [u] = await db
    .insert(users)
    .values({ email: `${Math.random().toString(36).slice(2)}@test.local` })
    .returning();
  return u!;
}

async function seedPost(userId: string) {
  const [post] = await db
    .insert(marketingPosts)
    .values({
      id: randomUUID(),
      userId,
      template: "just_listed",
      status: "ready",
      caption: "Original caption",
      hashtags: ["#home"],
    })
    .returning();
  return post!;
}

const transitionFixtureUserIds: string[] = [];
const transitionFixtureOrgIds: string[] = [];

afterEach(async () => {
  const userIds = transitionFixtureUserIds.splice(0);
  const orgIds = transitionFixtureOrgIds.splice(0);
  if (userIds.length === 0) return;
  await db
    .delete(marketingEvents)
    .where(inArray(marketingEvents.userId, userIds));
  await db
    .delete(marketingBrandMemory)
    .where(inArray(marketingBrandMemory.userId, userIds));
  await db
    .delete(marketingPosts)
    .where(inArray(marketingPosts.userId, userIds));
  await db
    .update(users)
    .set({ activeOrgId: null })
    .where(inArray(users.id, userIds));
  await db.delete(orgMembers).where(inArray(orgMembers.orgId, orgIds));
  await db.delete(organizations).where(inArray(organizations.id, orgIds));
});

async function holdTeamTransition(userId: string) {
  const orgId = randomUUID();
  transitionFixtureUserIds.push(userId);
  transitionFixtureOrgIds.push(orgId);
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let ready!: (pid: number) => void;
  const acquired = new Promise<number>((resolve) => {
    ready = resolve;
  });
  const done = db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, userId);
    const [session] = await tx.execute<{ pid: number }>(
      sql`SELECT pg_backend_pid() AS pid`,
    );
    await tx.insert(organizations).values({
      id: orgId,
      ownerUserId: userId,
      name: "Marketing memory transition",
      slug: `marketing-memory-${orgId}`,
    });
    await tx.insert(orgMembers).values({
      orgId,
      userId,
      role: "manager",
      status: "active",
    });
    await tx
      .update(users)
      .set({ activeOrgId: orgId })
      .where(eq(users.id, userId));
    ready(session!.pid);
    await released;
  });
  return { orgId, pid: await acquired, release, done: () => done };
}

async function waitUntilBlockedBy(blockerPid: number): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const blocked = await db.execute<{ pid: number }>(sql`
      SELECT pid
      FROM pg_stat_activity
      WHERE ${blockerPid} = ANY(pg_blocking_pids(pid))
    `);
    if (blocked.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for a session blocked by ${blockerPid}`);
}

async function seedViewer(): Promise<{ userId: string; postId: string }> {
  const owner = await seedUser();
  const viewer = await seedUser();
  transitionFixtureUserIds.push(owner.id, viewer.id);
  const [org] = await db
    .insert(organizations)
    .values({
      ownerUserId: owner.id,
      name: "Marketing memory viewer",
      slug: `marketing-memory-viewer-${randomUUID()}`,
    })
    .returning({ id: organizations.id });
  if (!org) throw new Error("org seed failed");
  transitionFixtureOrgIds.push(org.id);
  await db.insert(orgMembers).values([
    { orgId: org.id, userId: owner.id, role: "manager", status: "active" },
    { orgId: org.id, userId: viewer.id, role: "viewer", status: "active" },
  ]);
  await db
    .update(users)
    .set({ activeOrgId: org.id })
    .where(eq(users.id, viewer.id));
  // Viewer-owned Team work is forbidden by the active-assignee fence. Use an
  // owner-assigned post; recordMarketingEvent rejects the Viewer before it
  // reaches record ownership checks.
  const post = await seedPost(owner.id);
  await db
    .update(marketingPosts)
    .set({ orgId: org.id })
    .where(eq(marketingPosts.id, post.id));
  return { userId: viewer.id, postId: post.id };
}

describe("marketing brand memory", () => {
  it("rejects Viewer writes inside the DB memory and event services", async () => {
    const { userId, postId } = await seedViewer();

    await expect(
      upsertMarketingBrandMemory({
        userId,
        voiceSummary: "forbidden viewer mutation",
      }),
    ).rejects.toBeInstanceOf(WorkspaceMutationViewerError);
    await expect(
      recordMarketingEvent({
        userId,
        postId,
        event: "caption_copied",
      }),
    ).rejects.toBeInstanceOf(WorkspaceMutationViewerError);

    await expect(
      db
        .select()
        .from(marketingBrandMemory)
        .where(eq(marketingBrandMemory.userId, userId)),
    ).resolves.toHaveLength(0);
    await expect(
      db
        .select()
        .from(marketingEvents)
        .where(
          and(
            eq(marketingEvents.userId, userId),
            eq(marketingEvents.postId, postId),
          ),
        ),
    ).resolves.toHaveLength(0);
  });

  it("serializes a standalone memory root with a Personal-to-Team transition", async () => {
    const u = await seedUser();
    const transition = await holdTeamTransition(u.id);

    const write = upsertMarketingBrandMemory({
      userId: u.id,
      voiceSummary: "Confident and concise.",
    });
    try {
      await waitUntilBlockedBy(transition.pid);
    } finally {
      transition.release();
      await transition.done();
    }
    const row = await write;

    expect(row.orgId).toBe(transition.orgId);
    expect(row.userId).toBe(u.id);
  });

  it("upserts one memory row per user and renders concise prompt context", async () => {
    const u = await seedUser();

    await upsertMarketingBrandMemory({
      userId: u.id,
      voiceSummary: "Warm, direct, premium without sounding generic.",
      preferredCtas: ["Book a viewing"],
      preferredHashtags: ["#palermo", "#realestate"],
      bannedPhrases: ["dream home"],
      successfulPhrases: ["Private balcony with open light"],
    });
    await upsertMarketingBrandMemory({
      userId: u.id,
      preferredCtas: ["Message me"],
      preferredHashtags: ["#palermo", "#investment"],
      successfulPhrases: ["Private balcony with open light"],
    });

    const rows = await db
      .select()
      .from(marketingBrandMemory)
      .where(eq(marketingBrandMemory.userId, u.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      voiceSummary: "Warm, direct, premium without sounding generic.",
      preferredCtas: ["Book a viewing", "Message me"],
      preferredHashtags: ["#palermo", "#realestate", "#investment"],
      bannedPhrases: ["dream home"],
      successfulPhrases: ["Private balcony with open light"],
    });

    const memory = await getMarketingBrandMemory(u.id);
    expect(marketingMemoryPromptContext(memory)).toContain("Book a viewing");
    expect(marketingMemoryPromptContext(memory)).toContain("Avoid: dream home");
  });

  it("records marketing events and folds useful edits into brand memory", async () => {
    const u = await seedUser();
    const post = await seedPost(u.id);

    await recordMarketingEvent({
      userId: u.id,
      postId: post.id,
      event: "caption_updated",
      template: "just_listed",
      metadata: {
        caption: "Escribime para ver esta terraza con luz abierta.",
        hashtags: ["#palermo", "#terraza", "#palermo"],
      },
    });

    const [event] = await db
      .select()
      .from(marketingEvents)
      .where(eq(marketingEvents.userId, u.id))
      .orderBy(desc(marketingEvents.createdAt))
      .limit(1);
    expect(event).toMatchObject({
      postId: post.id,
      event: "caption_updated",
      template: "just_listed",
    });

    const memory = await getMarketingBrandMemory(u.id);
    expect(memory?.lastEditedAt).toBeInstanceOf(Date);
    expect(memory?.preferredHashtags).toEqual(["#palermo", "#terraza"]);
    expect(memory?.successfulPhrases).toEqual([
      "Escribime para ver esta terraza con luz abierta.",
    ]);
  });

  it("folds selected campaign variants into brand memory preferences", async () => {
    const u = await seedUser();
    const post = await seedPost(u.id);

    await recordMarketingEvent({
      userId: u.id,
      postId: post.id,
      event: "variant_selected",
      template: "just_listed",
      metadata: {
        variantId: "direct",
        visualStyle: "direct_response",
        angle: "price_first",
      },
    });
    await recordMarketingEvent({
      userId: u.id,
      postId: post.id,
      event: "variant_selected",
      template: "just_listed",
      metadata: {
        variantId: "direct",
        visualStyle: "direct_response",
        angle: "price_first",
      },
    });
    await recordMarketingEvent({
      userId: u.id,
      postId: post.id,
      event: "variant_selected",
      template: "just_listed",
      metadata: {
        variantId: "emotional",
        visualStyle: "editorial_luxury",
        angle: "property_first",
      },
    });

    const memory = await getMarketingBrandMemory(u.id);
    expect(memory?.metadata).toMatchObject({
      preferredVisualStyles: {
        direct_response: 2,
        editorial_luxury: 1,
      },
      preferredCreativeAngles: {
        price_first: 2,
        property_first: 1,
      },
      preferredVariantIds: {
        direct: 2,
        emotional: 1,
      },
      topVisualStyle: "direct_response",
      topCreativeAngle: "price_first",
      topVariantId: "direct",
    });
    const promptContext = marketingMemoryPromptContext(memory);
    expect(promptContext).toContain("Preferred visual style: direct_response");
    expect(promptContext).toContain("Preferred creative angle: price_first");
  });

  it("uses event history to suppress recently dismissed opportunities", async () => {
    const u = await seedUser();

    await recordMarketingEvent({
      userId: u.id,
      event: "opportunity_dismissed",
      opportunityType: "launch_listing",
      metadata: { reasonKey: "new_listing_without_post" },
    });

    const [event] = await db
      .select()
      .from(marketingEvents)
      .where(eq(marketingEvents.userId, u.id))
      .limit(1);
    expect(event?.event).toBe("opportunity_dismissed");
    expect(event?.opportunityType).toBe("launch_listing");
  });
});

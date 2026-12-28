import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";

const mocks = vi.hoisted(() => ({
  currentUser: null as null | {
    id: string;
    email: string;
    locale?: string | null;
    brandName?: string | null;
    brandLogoR2Key?: string | null;
  },
  renderMarketingPoster: vi.fn(async () => Buffer.from("png")),
  putObject: vi.fn(
    async (_key: string, _body: Buffer, _contentType: string) => undefined,
  ),
  deleteObjects: vi.fn(async () => undefined),
  getObjectBuffer: vi.fn(async () => Buffer.from("photo")),
  touchupImage: vi.fn(async () => ({
    bytes: Buffer.from("treated-photo"),
    mimeType: "image/png",
  })),
  getAppAccess: vi.fn(async () => ({
    hasAccess: true,
    hasMediaSpendAccess: true,
    plan: "solo",
  })),
  spend: vi.fn(),
  generateCaption: vi.fn(async () => ({
    caption: "Fresh listing copy",
    hashtags: ["#listing", "#realestate"],
    meta: { fallback: false, model: "test-model", costUsd: 0.01 },
  })),
  generateCreativeBrief: vi.fn(async () => ({
    creative: {
      visualStyle: "editorial_luxury",
      angle: "property_first",
      headline: "AI-selected launch angle",
      subheadline: "Balcony, pool, and a polished buyer-facing presentation.",
      featureBadge: "Balcony + pool",
      proofLine: "3 bd · 2 ba · 120 m²",
    },
    meta: { fallback: false, model: "test-model", costUsd: 0.01 },
  })),
  generateCampaignCreativeBrief: vi.fn(async () => ({
    recommendedVariantId: "recommended",
    recommendationReason:
      "Recommended because the listing has a strong lifestyle angle.",
    variants: [
      {
        id: "recommended",
        label: "Recommended",
        visualStyle: "editorial_luxury",
        angle: "property_first",
        targetBuyer: "Owner-occupier",
        selectedPhotoRole: "hero_living",
        recommendationReason:
          "Best balance of listing facts and visual appeal.",
        creative: {
          headline: "AI-selected launch angle",
          subheadline:
            "Balcony, pool, and a polished buyer-facing presentation.",
          featureBadge: "Balcony + pool",
          proofLine: "3 bd · 2 ba · 120 m²",
        },
      },
      {
        id: "emotional",
        label: "More emotional",
        visualStyle: "warm_lifestyle",
        angle: "lifestyle_first",
        targetBuyer: "Lifestyle buyer",
        selectedPhotoRole: "hero_living",
        recommendationReason: "Leads with how the home feels.",
        creative: {
          headline: "A calmer Palermo launch",
          subheadline: "Light, amenities, and a softer buyer story.",
          featureBadge: "Lifestyle angle",
          proofLine: "Palermo Soho",
        },
      },
      {
        id: "direct",
        label: "More direct",
        visualStyle: "direct_response",
        angle: "price_first",
        targetBuyer: "Active buyer",
        selectedPhotoRole: "hero_exterior",
        recommendationReason: "Leads with price and action.",
        creative: {
          headline: "New in Palermo Soho",
          subheadline: "$350,000 · 3 bd · 2 ba",
          featureBadge: "Schedule a tour",
          proofLine: "120 m²",
        },
      },
    ],
    meta: { fallback: false, model: "test-model", costUsd: 0.01 },
  })),
  generateCampaignCopy: vi.fn(async (_llm: unknown, input: any) => ({
    caption:
      input.variant.id === "recommended"
        ? "Fresh listing copy"
        : `${input.variant.label} listing copy`,
    hashtags: ["#listing", "#realestate"],
    copyPack: {
      description: `${input.variant.label} description`,
      socialBlurb: `${input.variant.label} social blurb`,
      emailTeaser: `${input.variant.label} email teaser`,
    },
    meta: { fallback: false, model: "test-model", costUsd: 0.01 },
  })),
  openRouterConstructor: vi.fn(),
  spendThrows: false,
  balanceReadCount: 0,
  onBalanceRead: null as null | ((count: number) => Promise<void>),
  onMemoryRead: null as null | (() => Promise<void>),
}));

vi.mock("@/lib/ensure-user", () => ({
  // resolveActorOrFail() narrows on UnauthenticatedError, so the mock must
  // export it or the narrowing itself throws a vitest mock error.
  UnauthenticatedError: class UnauthenticatedError extends Error {},
  ensureUser: async () => {
    if (!mocks.currentUser) throw new Error("missing test user");
    return mocks.currentUser;
  },
}));

vi.mock("@/lib/team-access", () => ({
  getAppAccess: mocks.getAppAccess,
}));

vi.mock("@reeltor/media/marketing-poster", () => ({
  renderMarketingPoster: mocks.renderMarketingPoster,
}));

vi.mock("@reeltor/storage-notify/r2", () => ({
  getObjectBuffer: mocks.getObjectBuffer,
  putObject: mocks.putObject,
  deleteObjects: mocks.deleteObjects,
}));

vi.mock("@reeltor/media/touchup", () => ({
  touchupImage: mocks.touchupImage,
}));

vi.mock("@/lib/marketing/caption", () => ({
  generateCaption: mocks.generateCaption,
}));

vi.mock("@/lib/marketing/creative-brief", () => ({
  generateCreativeBrief: mocks.generateCreativeBrief,
  generateCampaignCreativeBrief: mocks.generateCampaignCreativeBrief,
}));

vi.mock("@/lib/marketing/campaign-copy", () => ({
  generateCampaignCopy: mocks.generateCampaignCopy,
}));

vi.mock("@reeltor/conversation", () => {
  class MockLlmClient {
    constructor(options: unknown) {
      mocks.openRouterConstructor(options);
    }
  }
  return {
    OpenRouterClient: MockLlmClient,
    OpenAiCompatibleClient: MockLlmClient,
  };
});

vi.mock("@reeltor/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@reeltor/db")>();
  return {
    ...actual,
    getMarketingBrandMemory: vi.fn(
      async (...args: Parameters<typeof actual.getMarketingBrandMemory>) => {
        const result = await actual.getMarketingBrandMemory(...args);
        await mocks.onMemoryRead?.();
        return result;
      },
    ),
  };
});

import {
  acquireMarketingGenerationLock,
  changeMemberRole,
  createOrganization,
  db,
  getMarketingGenerationOperatorStatus,
  getWorkspaceMutationStatus,
  agentProfile,
  listingPhotos,
  listings,
  marketingBrandMemory,
  marketingEvents,
  marketingGenerationLocks,
  marketingGenerationReconciliations,
  MarketingGenerationReconciliationConflictError,
  marketingPostAssets,
  marketingPosts,
  lockWorkspaceTransition,
  orgMembers,
  organizations,
  reconcileMarketingGenerationOperator,
  reassignAllFromAgent,
  resolveWorkspaceScope,
  users,
  workspaceMutationFences,
  WorkspaceMutationInProgressError,
} from "@reeltor/db";
import {
  archiveMarketingPostAction,
  dismissMarketingOpportunityAction,
  duplicateMarketingPostAction,
  generateMarketingPostAction,
  markMarketingPostPublishedAction,
  quickPostAction,
  regenerateMarketingCaptionAction,
  recordMarketingPostEventAction,
  scheduleMarketingPostAction,
  unscheduleMarketingPostAction,
  updateMarketingPostCaptionAction,
} from "./_actions";

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedUser(postCredits: number) {
  const [user] = await db
    .insert(users)
    .values({
      email: `${rnd()}@test.local`,
      brandName: "Test Realty",
      locale: "en",
    })
    .returning();
  if (!user) throw new Error("user seed failed");

  if (postCredits > 0) {
  }

  mocks.currentUser = {
    id: user.id,
    email: user.email,
    locale: user.locale,
    brandName: user.brandName,
    brandLogoR2Key: user.brandLogoR2Key,
  };
  return user;
}

async function seedListing(
  userId: string,
  overrides: Partial<typeof listings.$inferInsert> = {},
) {
  const [listing] = await db
    .insert(listings)
    .values({
      userId,
      slug: `listing-${rnd()}`,
      addressFull: "123 Test Street",
      addressPublicPart: "Palermo Soho",
      priceCents: 35_000_000,
      currency: "USD",
      beds: 3,
      baths: 2,
      m2: 120,
      propertyType: "apartment",
      neighborhood: "Palermo",
      amenities: ["balcony", "pool"],
      ...overrides,
    })
    .returning();
  if (!listing) throw new Error("listing seed failed");

  const [photo] = await db
    .insert(listingPhotos)
    .values({
      listingId: listing.id,
      r2Key: `users/${userId}/listing-photo-${rnd()}.jpg`,
      orderIndex: 0,
    })
    .returning();
  if (!photo) throw new Error("photo seed failed");
  return { listing, photo };
}

async function seedListingWithoutPhoto(userId: string) {
  const [listing] = await db
    .insert(listings)
    .values({
      userId,
      slug: `listing-${rnd()}`,
      addressFull: "456 Empty Street",
      addressPublicPart: "Recoleta",
      priceCents: 50_000_000,
      currency: "USD",
      beds: 2,
      baths: 1,
      m2: 80,
      propertyType: "apartment",
      neighborhood: "Recoleta",
    })
    .returning();
  if (!listing) throw new Error("listing seed failed");
  return listing;
}

async function seedPost(
  userId: string,
  overrides: Partial<typeof marketingPosts.$inferInsert> = {},
) {
  const [post] = await db
    .insert(marketingPosts)
    .values({
      id: randomUUID(),
      userId,
      template: "just_listed",
      status: "ready",
      language: "en",
      caption: "Original caption",
      hashtags: ["#original"],
      templateInputs: {},
      listingSnapshot: { label: "Palermo Soho" },
      ...overrides,
    })
    .returning();
  if (!post) throw new Error("post seed failed");
  await db.insert(marketingPostAssets).values({
    postId: post.id,
    aspect: "1x1",
    r2Key: `users/${userId}/marketing/${post.id}/just_listed.1x1.png`,
    width: 1080,
    height: 1080,
  });
  return post;
}

beforeEach(async () => {
  mocks.currentUser = null;
  mocks.spend.mockReset();
  mocks.renderMarketingPoster.mockReset();
  mocks.renderMarketingPoster.mockResolvedValue(Buffer.from("png"));
  mocks.putObject.mockReset();
  mocks.putObject.mockResolvedValue(undefined);
  mocks.deleteObjects.mockReset();
  mocks.deleteObjects.mockResolvedValue(undefined);
  mocks.getObjectBuffer.mockReset();
  mocks.getObjectBuffer.mockResolvedValue(Buffer.from("photo"));
  mocks.touchupImage.mockReset();
  mocks.touchupImage.mockResolvedValue({
    bytes: Buffer.from("treated-photo"),
    mimeType: "image/png",
  });
  mocks.getAppAccess.mockReset();
  mocks.getAppAccess.mockResolvedValue({
    hasAccess: true,
    hasMediaSpendAccess: true,
    plan: "solo",
  });
  mocks.generateCaption.mockReset();
  mocks.generateCaption.mockResolvedValue({
    caption: "Fresh listing copy",
    hashtags: ["#listing", "#realestate"],
    meta: { fallback: false, model: "test-model", costUsd: 0.01 },
  });
  mocks.generateCreativeBrief.mockReset();
  mocks.generateCreativeBrief.mockResolvedValue({
    creative: {
      visualStyle: "editorial_luxury",
      angle: "property_first",
      headline: "AI-selected launch angle",
      subheadline: "Balcony, pool, and a polished buyer-facing presentation.",
      featureBadge: "Balcony + pool",
      proofLine: "3 bd · 2 ba · 120 m²",
    },
    meta: { fallback: false, model: "test-model", costUsd: 0.01 },
  });
  mocks.generateCampaignCreativeBrief.mockReset();
  mocks.generateCampaignCreativeBrief.mockResolvedValue({
    recommendedVariantId: "recommended",
    recommendationReason:
      "Recommended because the listing has a strong lifestyle angle.",
    variants: [
      {
        id: "recommended",
        label: "Recommended",
        visualStyle: "editorial_luxury",
        angle: "property_first",
        targetBuyer: "Owner-occupier",
        selectedPhotoRole: "hero_living",
        recommendationReason:
          "Best balance of listing facts and visual appeal.",
        creative: {
          headline: "AI-selected launch angle",
          subheadline:
            "Balcony, pool, and a polished buyer-facing presentation.",
          featureBadge: "Balcony + pool",
          proofLine: "3 bd · 2 ba · 120 m²",
        },
      },
      {
        id: "emotional",
        label: "More emotional",
        visualStyle: "warm_lifestyle",
        angle: "lifestyle_first",
        targetBuyer: "Lifestyle buyer",
        selectedPhotoRole: "hero_living",
        recommendationReason: "Leads with how the home feels.",
        creative: {
          headline: "A calmer Palermo launch",
          subheadline: "Light, amenities, and a softer buyer story.",
          featureBadge: "Lifestyle angle",
          proofLine: "Palermo Soho",
        },
      },
      {
        id: "direct",
        label: "More direct",
        visualStyle: "direct_response",
        angle: "price_first",
        targetBuyer: "Active buyer",
        selectedPhotoRole: "hero_exterior",
        recommendationReason: "Leads with price and action.",
        creative: {
          headline: "New in Palermo Soho",
          subheadline: "$350,000 · 3 bd · 2 ba",
          featureBadge: "Schedule a tour",
          proofLine: "120 m²",
        },
      },
    ],
    meta: { fallback: false, model: "test-model", costUsd: 0.01 },
  });
  mocks.generateCampaignCopy.mockReset();
  mocks.generateCampaignCopy.mockImplementation(
    async (_llm: unknown, input: any) => ({
      caption:
        input.variant.id === "recommended"
          ? "Fresh listing copy"
          : `${input.variant.label} listing copy`,
      hashtags: ["#listing", "#realestate"],
      copyPack: {
        description: `${input.variant.label} description`,
        socialBlurb: `${input.variant.label} social blurb`,
        emailTeaser: `${input.variant.label} email teaser`,
      },
      meta: { fallback: false, model: "test-model", costUsd: 0.01 },
    }),
  );
  mocks.openRouterConstructor.mockReset();
  mocks.spendThrows = false;
  mocks.balanceReadCount = 0;
  mocks.onBalanceRead = null;
  mocks.onMemoryRead = null;

  await db.delete(marketingPostAssets);
  await db.delete(marketingEvents);
  await db.delete(marketingBrandMemory);
  await db.delete(marketingPosts);
  await db.delete(marketingGenerationReconciliations);
  await db.delete(marketingGenerationLocks);
  await db.update(workspaceMutationFences).set({
    leaseToken: null,
    operationKey: null,
    kind: null,
    phase: null,
    capturedScopeKind: null,
    capturedOrgId: null,
    capturedRole: null,
    leaseExpiresAt: null,
    heartbeatAt: null,
    startedAt: null,
  });
  await db.delete(listingPhotos);
  await db.delete(listings);
  await db.delete(agentProfile);
  await db.delete(orgMembers);
  await db.delete(organizations);
  await db.delete(users);
});

/** Make the current test user an active read-only (viewer) member of a fresh
 *  org, with their workspace pointed at it. FIX B: generation must be blocked. */
async function makeCurrentUserViewer(userId: string): Promise<void> {
  const [owner] = await db
    .insert(users)
    .values({ email: `owner-${rnd()}@test.local` })
    .returning();
  if (!owner) throw new Error("owner seed failed");
  const [org] = await db
    .insert(organizations)
    .values({
      name: "Palermo Realty",
      slug: `palermo-${rnd()}`,
      ownerUserId: owner.id,
    })
    .returning();
  if (!org) throw new Error("org seed failed");
  await db.insert(orgMembers).values([
    { orgId: org.id, userId: owner.id, role: "manager", status: "active" },
    { orgId: org.id, userId, role: "viewer", status: "active" },
  ]);
  await db
    .update(users)
    .set({ activeOrgId: org.id })
    .where(eq(users.id, userId));
}

async function makeCurrentUserAgent(userId: string): Promise<{ orgId: string; ownerId: string }> {
  const [owner] = await db
    .insert(users)
    .values({ email: `agent-owner-${rnd()}@test.local` })
    .returning();
  if (!owner) throw new Error("owner seed failed");
  const [org] = await db
    .insert(organizations)
    .values({
      name: "Marketing authority barrier",
      slug: `marketing-authority-${rnd()}`,
      ownerUserId: owner.id,
    })
    .returning();
  if (!org) throw new Error("org seed failed");
  await db.insert(orgMembers).values([
    { orgId: org.id, userId: owner.id, role: "manager", status: "active" },
    { orgId: org.id, userId, role: "agent", status: "active" },
  ]);
  await db
    .update(users)
    .set({ activeOrgId: org.id })
    .where(eq(users.id, userId));
  await db
    .update(marketingPosts)
    .set({ orgId: org.id })
    .where(eq(marketingPosts.userId, userId));
  await db
    .update(listings)
    .set({ orgId: org.id })
    .where(eq(listings.userId, userId));
  return { orgId: org.id, ownerId: owner.id };
}

async function reassignCurrentTeamWorkToOwner(
  userId: string,
  orgId: string,
): Promise<string> {
  const [org] = await db
    .select({ ownerUserId: organizations.ownerUserId })
    .from(organizations)
    .where(eq(organizations.id, orgId));
  if (!org) throw new Error("organization seed missing");
  await reassignAllFromAgent({
    orgId,
    fromUserId: userId,
    toUserId: org.ownerUserId,
  });
  return org.ownerUserId;
}

async function beginViewerDemotion(userId: string, orgId: string) {
  await reassignCurrentTeamWorkToOwner(userId, orgId);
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
    await tx
      .update(orgMembers)
      .set({ role: "viewer" })
      .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId)));
    ready(session!.pid);
    await released;
  });
  return { pid: await acquired, release, done };
}

async function beginOrganizationRowBlock(orgId: string) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let ready!: (pid: number) => void;
  const acquired = new Promise<number>((resolve) => {
    ready = resolve;
  });
  const done = db.transaction(async (tx) => {
    const [session] = await tx.execute<{ pid: number }>(
      sql`SELECT pg_backend_pid() AS pid`,
    );
    await tx
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .for("update");
    ready(session!.pid);
    await released;
  });
  return { pid: await acquired, release, done };
}

async function waitUntilBlockedBy(blockerPid: number): Promise<number> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const blocked = await db.execute<{ pid: number }>(sql`
      SELECT pid FROM pg_stat_activity
      WHERE ${blockerPid} = ANY(pg_blocking_pids(pid))
    `);
    if (blocked.length > 0) return blocked[0]!.pid;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for session blocked by ${blockerPid}`);
}

describe("generateMarketingPostAction", () => {
  it("disables hidden OpenRouter retries inside the durable campaign fence", async () => {
    await seedUser(1);

    await expect(
      generateMarketingPostAction({
        template: "brand_card",
        aspects: ["1x1"],
        requestId: `single-http-attempt-${rnd()}`,
        templateInputs: { brandHeadline: "Hi", brandCta: "Message me" },
      }),
    ).resolves.toMatchObject({ ok: true });

    expect(mocks.openRouterConstructor).toHaveBeenCalledWith(
      expect.objectContaining({ maxAttempts: 1 }),
    );
  });

  it("serializes campaign HTTP calls so one durable operation is ambiguous at a time", async () => {
    await seedUser(1);
    let releaseFirst!: () => void;
    const firstReleased = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstStarted!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    mocks.generateCampaignCopy.mockImplementation(
      async (_llm: unknown, input: any) => {
        if (input.variant.id === "recommended") {
          firstStarted();
          await firstReleased;
        }
        return {
          caption: `${input.variant.label} listing copy`,
          hashtags: ["#listing", "#realestate"],
          copyPack: {
            description: `${input.variant.label} description`,
            socialBlurb: `${input.variant.label} social blurb`,
            emailTeaser: `${input.variant.label} email teaser`,
          },
          meta: { fallback: false, model: "test-model", costUsd: 0.01 },
        };
      },
    );

    const generation = generateMarketingPostAction({
      template: "brand_card",
      aspects: ["1x1"],
      requestId: `serial-provider-${rnd()}`,
      templateInputs: { brandHeadline: "Hi", brandCta: "Message me" },
    });
    await firstEntered;

    expect(mocks.generateCampaignCopy).toHaveBeenCalledTimes(1);
    releaseFirst();
    await expect(generation).resolves.toMatchObject({ ok: true });
    expect(mocks.generateCampaignCopy).toHaveBeenCalledTimes(3);
  });

  it("returns a typed error for a malformed payload before auth", async () => {
    await expect(generateMarketingPostAction(null as never)).resolves.toEqual({
      ok: false,
      error: "missing_required_field",
    });

    expect(mocks.getAppAccess).not.toHaveBeenCalled();
    expect(mocks.renderMarketingPoster).not.toHaveBeenCalled();
  });

  it("FIX B: blocks a read-only viewer member with viewer_read_only, no render", async () => {
    const user = await seedUser(3);
    await makeCurrentUserViewer(user.id);

    const result = await generateMarketingPostAction({
      template: "brand_card",
      aspects: ["1x1"],
      requestId: `req-${rnd()}`,
      templateInputs: { brandHeadline: "Hi", brandCta: "Message me" },
    });

    expect(result).toEqual({ ok: false, error: "viewer_read_only" });
    expect(mocks.renderMarketingPoster).not.toHaveBeenCalled();
    expect(mocks.spend).not.toHaveBeenCalled();
  });

  it("rechecks Agent authority at provider start and calls no provider after Viewer demotion", async () => {
    const user = await seedUser(3);
    const { orgId, ownerId } = await makeCurrentUserAgent(user.id);
    const blocker = await beginOrganizationRowBlock(orgId);
    const demotion = changeMemberRole({
      orgId,
      userId: user.id,
      role: "viewer",
      actorUserId: ownerId,
    });
    const demotionPid = await waitUntilBlockedBy(blocker.pid);
    const generation = generateMarketingPostAction({
      template: "brand_card",
      aspects: ["1x1"],
      requestId: `demote-before-provider-${rnd()}`,
      templateInputs: { brandHeadline: "Hi", brandCta: "Message me" },
    });
    await waitUntilBlockedBy(demotionPid);
    blocker.release();
    await blocker.done;
    await demotion;
    const result = await generation;

    expect(result).toEqual({ ok: false, error: "viewer_read_only" });
    expect(mocks.generateCampaignCreativeBrief).not.toHaveBeenCalled();
    expect(mocks.generateCampaignCopy).not.toHaveBeenCalled();
    expect(mocks.touchupImage).not.toHaveBeenCalled();
    expect(mocks.renderMarketingPoster).not.toHaveBeenCalled();
    expect(await db.select().from(marketingGenerationLocks)).toEqual([]);
    await expect(getWorkspaceMutationStatus(user.id)).resolves.toMatchObject({
      state: "idle",
    });
  });

  it("keeps Agent authority fenced after provider start until terminal marketing settlement", async () => {
    const user = await seedUser(3);
    const { orgId, ownerId } = await makeCurrentUserAgent(user.id);
    let providerEntered!: () => void;
    const providerStarted = new Promise<void>((resolve) => {
      providerEntered = resolve;
    });
    let releaseProvider!: () => void;
    const providerBarrier = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    const generateCreative =
      mocks.generateCampaignCreativeBrief.getMockImplementation();
    if (!generateCreative) throw new Error("creative provider mock missing");
    mocks.generateCampaignCreativeBrief.mockImplementation(async (...args) => {
      providerEntered();
      await providerBarrier;
      return generateCreative(...args);
    });

    const generation = generateMarketingPostAction({
      template: "brand_card",
      aspects: ["1x1"],
      requestId: `demote-after-provider-${rnd()}`,
      templateInputs: { brandHeadline: "Hi", brandCta: "Message me" },
    });
    await providerStarted;
    const [providerIntent] = await db
      .select({ providerStartedAt: marketingGenerationLocks.providerStartedAt })
      .from(marketingGenerationLocks)
      .where(eq(marketingGenerationLocks.userId, user.id));
    expect(providerIntent?.providerStartedAt).toBeInstanceOf(Date);

    const demotionOutcome = await changeMemberRole({
      orgId,
      userId: user.id,
      role: "viewer",
      actorUserId: ownerId,
    }).then(
      () => ({ error: null }),
      (error: unknown) => ({ error }),
    );
    releaseProvider();
    const result = await generation;

    expect(demotionOutcome.error).toBeInstanceOf(
      WorkspaceMutationInProgressError,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected marketing generation to settle");
    await expect(
      db
        .select()
        .from(marketingPosts)
        .where(eq(marketingPosts.id, result.postId)),
    ).resolves.toHaveLength(1);
    await expect(
      reassignCurrentTeamWorkToOwner(user.id, orgId),
    ).resolves.toBeTruthy();
    await expect(
      changeMemberRole({ orgId, userId: user.id, role: "viewer", actorUserId: ownerId }),
    ).resolves.toBeUndefined();
  });

  it("FIX B: an agent member (non-viewer) is not blocked by the viewer guard", async () => {
    const user = await seedUser(3);
    // Make them an AGENT member (not a viewer) to prove the guard is role-specific.
    const [owner] = await db
      .insert(users)
      .values({ email: `owner-${rnd()}@test.local` })
      .returning();
    const [org] = await db
      .insert(organizations)
      .values({
        name: "Palermo Realty",
        slug: `palermo-${rnd()}`,
        ownerUserId: owner!.id,
      })
      .returning();
    await db.insert(orgMembers).values([
      { orgId: org!.id, userId: owner!.id, role: "manager", status: "active" },
      { orgId: org!.id, userId: user.id, role: "agent", status: "active" },
    ]);
    // Fund the org pool so the agent's post spend has budget.
    await db
      .update(users)
      .set({ activeOrgId: org!.id })
      .where(eq(users.id, user.id));

    const result = await generateMarketingPostAction({
      template: "brand_card",
      aspects: ["1x1"],
      requestId: `req-${rnd()}`,
      templateInputs: { brandHeadline: "Hi", brandCta: "Message me" },
    });

    expect(result.ok).toBe(true);
  });

  it("rejects invalid template, empty request id, and missing open house time before auth", async () => {
    await expect(
      generateMarketingPostAction({
        listingId: "00000000-0000-0000-0000-000000000000",
        template: "bad" as never,
        aspects: ["1x1"],
        requestId: `req-${rnd()}`,
      }),
    ).resolves.toEqual({ ok: false, error: "invalid_template" });

    await expect(
      generateMarketingPostAction({
        listingId: "00000000-0000-0000-0000-000000000000",
        template: "just_listed",
        aspects: ["1x1"],
        requestId: "",
      }),
    ).resolves.toEqual({ ok: false, error: "missing_required_field" });

    await expect(
      generateMarketingPostAction({
        listingId: "00000000-0000-0000-0000-000000000000",
        template: "brand_card",
        aspects: ["1x1"],
        requestId: "x".repeat(129),
      }),
    ).resolves.toEqual({ ok: false, error: "missing_required_field" });

    await expect(
      generateMarketingPostAction({
        listingId: "00000000-0000-0000-0000-000000000000",
        template: "open_house",
        aspects: ["1x1"],
        requestId: `req-${rnd()}`,
      }),
    ).resolves.toEqual({ ok: false, error: "missing_required_field" });

    expect(mocks.getAppAccess).not.toHaveBeenCalled();
    expect(mocks.renderMarketingPoster).not.toHaveBeenCalled();
  });

  it("rejects unknown, non-string, or oversized template inputs before auth", async () => {
    await expect(
      generateMarketingPostAction({
        template: "brand_card",
        aspects: ["1x1"],
        requestId: `req-${rnd()}`,
        templateInputs: { unknown: "value" },
      }),
    ).resolves.toEqual({ ok: false, error: "missing_required_field" });

    await expect(
      generateMarketingPostAction({
        template: "brand_card",
        aspects: ["1x1"],
        requestId: `req-${rnd()}`,
        templateInputs: { brandHeadline: 123 as never },
      }),
    ).resolves.toEqual({ ok: false, error: "missing_required_field" });

    await expect(
      generateMarketingPostAction({
        template: "brand_card",
        aspects: ["1x1"],
        requestId: `req-${rnd()}`,
        templateInputs: { brandHeadline: "x".repeat(241) },
      }),
    ).resolves.toEqual({ ok: false, error: "missing_required_field" });

    expect(mocks.getAppAccess).not.toHaveBeenCalled();
    expect(mocks.generateCaption).not.toHaveBeenCalled();
  });

  it("rejects empty, duplicate, or unknown aspects before auth or rendering", async () => {
    await expect(
      generateMarketingPostAction({
        listingId: "00000000-0000-0000-0000-000000000000",
        template: "just_listed",
        aspects: [],
        requestId: `req-${rnd()}`,
      }),
    ).resolves.toEqual({ ok: false, error: "invalid_aspect" });

    await expect(
      generateMarketingPostAction({
        listingId: "00000000-0000-0000-0000-000000000000",
        template: "just_listed",
        aspects: ["1x1", "1x1"],
        requestId: `req-${rnd()}`,
      }),
    ).resolves.toEqual({ ok: false, error: "invalid_aspect" });

    await expect(
      generateMarketingPostAction({
        listingId: "00000000-0000-0000-0000-000000000000",
        template: "just_listed",
        aspects: ["1x1", "bad" as never],
        requestId: `req-${rnd()}`,
      }),
    ).resolves.toEqual({ ok: false, error: "invalid_aspect" });

    expect(mocks.getAppAccess).not.toHaveBeenCalled();
    expect(mocks.renderMarketingPoster).not.toHaveBeenCalled();
  });

  it("returns listing_not_found, no_photo, and photo_not_found as typed errors", async () => {
    const user = await seedUser(3);
    const emptyListing = await seedListingWithoutPhoto(user.id);
    const { listing } = await seedListing(user.id);

    await expect(
      generateMarketingPostAction({
        listingId: "00000000-0000-0000-0000-000000000000",
        template: "just_listed",
        aspects: ["1x1"],
        requestId: `req-${rnd()}`,
      }),
    ).resolves.toEqual({ ok: false, error: "listing_not_found" });

    await expect(
      generateMarketingPostAction({
        listingId: emptyListing.id,
        template: "just_listed",
        aspects: ["1x1"],
        requestId: `req-${rnd()}`,
      }),
    ).resolves.toEqual({ ok: false, error: "no_photo" });

    await db
      .insert(listingPhotos)
      .values({ listingId: emptyListing.id, r2Key: "k.jpg", orderIndex: 0, isPublic: false });
    await expect(
      generateMarketingPostAction({
        listingId: emptyListing.id,
        template: "just_listed",
        aspects: ["1x1"],
        requestId: `req-${rnd()}`,
      }),
    ).resolves.toEqual({ ok: false, error: "no_public_photo" });

    await expect(
      generateMarketingPostAction({
        listingId: listing.id,
        heroPhotoId: "00000000-0000-0000-0000-000000000000",
        template: "just_listed",
        aspects: ["1x1"],
        requestId: `req-${rnd()}`,
      }),
    ).resolves.toEqual({ ok: false, error: "photo_not_found" });

    expect(mocks.renderMarketingPoster).not.toHaveBeenCalled();
    expect(mocks.putObject).not.toHaveBeenCalled();
  });

  it("rejects sample listings before photo fetch, render, or credit spend", async () => {
    const user = await seedUser(1);
    const { listing } = await seedListing(user.id, { isSample: true });

    const result = await generateMarketingPostAction({
      listingId: listing.id,
      template: "just_listed",
      aspects: ["1x1"],
      requestId: `req-${rnd()}`,
    });

    expect(result).toEqual({ ok: false, error: "listing_not_found" });
    expect(mocks.getObjectBuffer).not.toHaveBeenCalled();
    expect(mocks.renderMarketingPoster).not.toHaveBeenCalled();
    expect(mocks.putObject).not.toHaveBeenCalled();
    expect(mocks.spend).not.toHaveBeenCalled();
  });

  it("rejects a zero-credit sample before checking or mutating generation locks", async () => {
    const user = await seedUser(0);
    const { listing } = await seedListing(user.id, { isSample: true });
    const existingRequestId = `other-${rnd()}`;
    await db.insert(marketingGenerationLocks).values({
      userId: user.id,
      requestId: existingRequestId,
      lockedAt: new Date(),
    });

    const result = await generateMarketingPostAction({
      listingId: listing.id,
      template: "just_listed",
      aspects: ["1x1"],
      requestId: `sample-${rnd()}`,
    });

    expect(result).toEqual({ ok: false, error: "listing_not_found" });
    expect(await db.select().from(marketingGenerationLocks)).toEqual([
      expect.objectContaining({
        userId: user.id,
        requestId: existingRequestId,
      }),
    ]);
    expect(mocks.getObjectBuffer).not.toHaveBeenCalled();
    expect(mocks.renderMarketingPoster).not.toHaveBeenCalled();
    expect(mocks.putObject).not.toHaveBeenCalled();
    expect(mocks.spend).not.toHaveBeenCalled();
  });

  it("does not allow generating from another user listing", async () => {
    const owner = await seedUser(1);
    const { listing } = await seedListing(owner.id);
    const otherUser = await seedUser(1);

    const result = await generateMarketingPostAction({
      listingId: listing.id,
      template: "just_listed",
      aspects: ["1x1"],
      requestId: `req-${rnd()}`,
    });

    expect(result).toEqual({ ok: false, error: "listing_not_found" });
    expect(mocks.renderMarketingPoster).not.toHaveBeenCalled();
    expect(mocks.putObject).not.toHaveBeenCalled();
  });

  it("trims and persists bounded template inputs", async () => {
    const user = await seedUser(1);

    const result = await generateMarketingPostAction({
      template: "brand_card",
      aspects: ["1x1"],
      requestId: `  req-${rnd()}  `,
      templateInputs: {
        brandHeadline: "  Sell with stronger content  ",
        brandCta: "  Message me  ",
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    const [post] = await db
      .select()
      .from(marketingPosts)
      .where(eq(marketingPosts.id, result.postId));
    expect(post?.requestId).toEqual(expect.stringMatching(/^req-/));
    expect(post?.requestId?.endsWith(" ")).toBe(false);
    expect(post?.templateInputs).toEqual({
      brandHeadline: "Sell with stronger content",
      brandCta: "Message me",
    });
  });

  it("quick-generates a brand card without requiring a listing", async () => {
    const user = await seedUser(1);

    const result = await quickPostAction({
      template: "brand_card",
      templateInputs: {
        brandHeadline: "Stay visible while your next listing lands",
        brandCta: "Message me for a sharper plan",
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    const [post] = await db
      .select()
      .from(marketingPosts)
      .where(eq(marketingPosts.id, result.postId));
    expect(post?.userId).toBe(user.id);
    expect(post?.listingId).toBeNull();
    expect(post?.template).toBe("brand_card");
    expect(mocks.getObjectBuffer).not.toHaveBeenCalled();
  });

  it("generates campaign variants, renders each aspect, and spends one post credit", async () => {
    const user = await seedUser(2);
    const { listing, photo } = await seedListing(user.id);

    const result = await generateMarketingPostAction({
      listingId: listing.id,
      heroPhotoId: photo.id,
      template: "just_listed",
      aspects: ["1x1", "4x5", "9x16"],
      requestId: `req-${rnd()}`,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    expect(result.campaign?.variants).toHaveLength(3);
    expect(result.campaign?.recommendedVariantId).toBe("recommended");
    expect(
      result.campaign?.variants.flatMap((variant) => variant.assets),
    ).toHaveLength(9);

    const posts = await db
      .select()
      .from(marketingPosts)
      .where(eq(marketingPosts.userId, user.id));
    const assets = await db
      .select()
      .from(marketingPostAssets)
      .where(eq(marketingPostAssets.postId, result.postId));

    expect(posts).toHaveLength(1);
    expect(assets.map((asset) => asset.aspect).sort()).toEqual([
      "1x1",
      "4x5",
      "9x16",
    ]);
    expect(result.assets.map((asset) => asset.aspect).sort()).toEqual([
      "1x1",
      "4x5",
      "9x16",
    ]);
    expect(mocks.renderMarketingPoster).toHaveBeenCalledTimes(9);
    expect(mocks.putObject).toHaveBeenCalledTimes(9);

    const [post] = await db
      .select()
      .from(marketingPosts)
      .where(eq(marketingPosts.id, result.postId));
    expect(post?.generationMeta).toEqual(
      expect.objectContaining({
        campaign: expect.objectContaining({
          campaignVersion: 2,
          recommendedVariantId: "recommended",
          variants: expect.arrayContaining([
            expect.objectContaining({ id: "recommended" }),
            expect.objectContaining({ id: "emotional" }),
            expect.objectContaining({ id: "direct" }),
          ]),
        }),
      }),
    );
  });

  it("persists every staged object key before account deletion can inventory the user", async () => {
    const user = await seedUser(1);
    const { listing } = await seedListing(user.id);
    let reachedUpload!: () => void;
    let releaseUpload!: () => void;
    const uploadReached = new Promise<void>((resolve) => {
      reachedUpload = resolve;
    });
    const uploadReleased = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    mocks.putObject.mockImplementationOnce(async () => {
      reachedUpload();
      await uploadReleased;
    });

    const generation = generateMarketingPostAction({
      listingId: listing.id,
      template: "just_listed",
      aspects: ["1x1"],
      requestId: `fenced-${rnd()}`,
    });
    await uploadReached;

    let deletionFenceAcquired = false;
    const inventory = db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`account-delete:${user.id}`}, 0))`,
      );
      deletionFenceAcquired = true;
      const posts = await tx
        .select({ id: marketingPosts.id, hero: marketingPosts.heroPhotoR2Key })
        .from(marketingPosts)
        .where(eq(marketingPosts.userId, user.id));
      const assets = posts.length
        ? await tx
            .select({ key: marketingPostAssets.r2Key })
            .from(marketingPostAssets)
            .where(eq(marketingPostAssets.postId, posts[0]!.id))
        : [];
      return { posts, assets };
    });

    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(deletionFenceAcquired).toBe(false);
    releaseUpload();

    const result = await generation;
    expect(result.ok).toBe(true);
    const inventoried = await inventory;
    expect(inventoried.posts).toHaveLength(1);
    expect(inventoried.assets).toHaveLength(1);
    expect(inventoried.posts[0]!.hero).toBeTruthy();
    expect(inventoried.assets[0]!.key).toMatch(/just_listed\.1x1\.png$/);
  });

  it("chooses the strongest public touched-up hero photo by default", async () => {
    const user = await seedUser(1);
    const { listing, photo } = await seedListing(user.id);
    await db
      .update(listingPhotos)
      .set({ roomTag: "bathroom", orderIndex: 0 })
      .where(eq(listingPhotos.id, photo.id));
    await db.insert(listingPhotos).values([
      {
        listingId: listing.id,
        r2Key: `users/${user.id}/private-pool.jpg`,
        touchedUpR2Key: `users/${user.id}/private-pool-ai.png`,
        roomTag: "pool",
        isPublic: false,
        orderIndex: 1,
      },
      {
        listingId: listing.id,
        r2Key: `users/${user.id}/living.jpg`,
        touchedUpR2Key: `users/${user.id}/living-ai.png`,
        roomTag: "living",
        orderIndex: 3,
      },
    ]);

    const result = await generateMarketingPostAction({
      listingId: listing.id,
      template: "just_listed",
      aspects: ["1x1"],
      requestId: `req-${rnd()}`,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    expect(mocks.getObjectBuffer).toHaveBeenCalledWith(
      `users/${user.id}/living-ai.png`,
    );
    const [post] = await db
      .select()
      .from(marketingPosts)
      .where(eq(marketingPosts.id, result.postId));
    expect(post?.heroPhotoR2Key).toBe(`users/${user.id}/living-ai.png`);
    // Neither the poster nor the carousel slides may use the hidden photo.
    expect(JSON.stringify([post, mocks.getObjectBuffer.mock.calls])).not.toContain(
      "private-pool",
    );
  });

  it("reuses an existing touched-up photo without spending touchup credits", async () => {
    const user = await seedUser(1);
    const { listing, photo } = await seedListing(user.id);
    await db
      .update(listingPhotos)
      .set({ touchedUpR2Key: `users/${user.id}/living-ai.png` })
      .where(eq(listingPhotos.id, photo.id));

    const result = await generateMarketingPostAction({
      listingId: listing.id,
      template: "just_listed",
      aspects: ["1x1"],
      requestId: `req-${rnd()}`,
      imageTreatment: { mode: "apply", preset: "marketing_clean" },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    expect(mocks.touchupImage).not.toHaveBeenCalled();
    expect(mocks.getObjectBuffer).toHaveBeenCalledWith(
      `users/${user.id}/living-ai.png`,
    );
    expect(result.campaign).toBeDefined();
    expect(result.campaign!.imageTreatment).toMatchObject({
      used: true,
      treatedPhotoKey: `users/${user.id}/living-ai.png`,
      creditKind: null,
    });
  });

  it("applies premium image treatment and records touchup metadata", async () => {
    const user = await seedUser(1);
    const { listing } = await seedListing(user.id);

    const result = await generateMarketingPostAction({
      listingId: listing.id,
      template: "just_listed",
      aspects: ["1x1"],
      requestId: `req-${rnd()}`,
      imageTreatment: { mode: "apply", preset: "marketing_warm" },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    expect(mocks.touchupImage).toHaveBeenCalled();
    expect(mocks.putObject).toHaveBeenCalledWith(
      expect.stringContaining("/treatments/"),
      Buffer.from("treated-photo"),
      "image/png",
    );
    expect(result.campaign).toBeDefined();
    expect(result.campaign!.imageTreatment).toMatchObject({
      used: true,
      preset: "marketing_warm",
      creditKind: null,
    });
  });

  it("blocks Personal-to-Team migration during provider work until terminal settlement", async () => {
    const user = await seedUser(1);
    const { listing } = await seedListing(user.id);
    let releaseTreatment!: () => void;
    const treatmentReleased = new Promise<void>((resolve) => {
      releaseTreatment = resolve;
    });
    let treatmentEntered!: () => void;
    const treatmentReady = new Promise<void>((resolve) => {
      treatmentEntered = resolve;
    });
    mocks.touchupImage.mockImplementationOnce(async () => {
      treatmentEntered();
      await treatmentReleased;
      return { bytes: Buffer.from("treated-photo"), mimeType: "image/png" };
    });

    const generation = generateMarketingPostAction({
      listingId: listing.id,
      template: "just_listed",
      aspects: ["1x1"],
      requestId: `transition-${rnd()}`,
      imageTreatment: { mode: "apply", preset: "marketing_clean" },
    });
    await treatmentReady;
    await expect(
      createOrganization({
        ownerUserId: user.id,
        name: `Marketing Transition ${rnd()}`,
      }),
    ).rejects.toBeInstanceOf(WorkspaceMutationInProgressError);
    await expect(
      db.select().from(users).where(eq(users.id, user.id)),
    ).resolves.toHaveLength(1);
    releaseTreatment();

    await expect(generation).resolves.toMatchObject({ ok: true });
    const created = await createOrganization({
      ownerUserId: user.id,
      name: `Marketing Transition Settled ${rnd()}`,
    });
    await expect(
      db.select().from(users).where(eq(users.id, user.id)),
    ).resolves.toHaveLength(1);
    expect(created.org.id).toBeTruthy();
    await expect(
      db
        .select()
        .from(marketingGenerationLocks)
        .where(eq(marketingGenerationLocks.userId, user.id)),
    ).resolves.toHaveLength(0);
  });

  it("passes the profile focus into campaign generation", async () => {
    const user = await seedUser(1);
    await db.insert(agentProfile).values({
      userId: user.id,
      slug: `focus-${rnd()}`,
      displayName: "Focus Agent",
      focus: "listing_side",
      toneSummary: "Sharp and local",
    });
    const { listing } = await seedListing(user.id);

    const result = await generateMarketingPostAction({
      listingId: listing.id,
      template: "just_listed",
      aspects: ["1x1"],
      requestId: `req-${rnd()}`,
    });

    expect(result.ok).toBe(true);
    expect(mocks.generateCampaignCreativeBrief).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        agentFocus: "listing_side",
        toneSummary: "Sharp and local",
      }),
      { providerFailureMode: "throw" },
    );
    expect(mocks.generateCampaignCopy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        agentFocus: "listing_side",
        toneSummary: "Sharp and local",
      }),
      { providerFailureMode: "throw" },
    );
  });

  it("uses brand memory in prompts and records a generated event", async () => {
    const user = await seedUser(1);
    await db.insert(marketingBrandMemory).values({
      userId: user.id,
      voiceSummary: "Warm and specific, never generic.",
      preferredCtas: ["Book a viewing"],
      preferredHashtags: ["#palermo"],
      bannedPhrases: ["dream home"],
      successfulPhrases: ["Private balcony with open light"],
    });
    const { listing } = await seedListing(user.id);

    const result = await generateMarketingPostAction({
      listingId: listing.id,
      template: "just_listed",
      aspects: ["1x1"],
      requestId: `req-${rnd()}`,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    expect(mocks.generateCampaignCreativeBrief).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        toneSummary: expect.stringContaining("Avoid: dream home"),
      }),
      { providerFailureMode: "throw" },
    );
    const events = await db
      .select()
      .from(marketingEvents)
      .where(eq(marketingEvents.userId, user.id));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      postId: result.postId,
      listingId: listing.id,
      event: "post_generated",
      template: "just_listed",
    });
    const [memory] = await db
      .select()
      .from(marketingBrandMemory)
      .where(eq(marketingBrandMemory.userId, user.id));
    expect(memory?.preferredHashtags).toEqual([
      "#palermo",
      "#listing",
      "#realestate",
    ]);
  });

  it("passes the AI campaign brief into poster rendering and saves it in generation meta", async () => {
    const user = await seedUser(1);
    const { listing } = await seedListing(user.id);

    const result = await generateMarketingPostAction({
      listingId: listing.id,
      template: "just_listed",
      aspects: ["1x1"],
      requestId: `req-${rnd()}`,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    expect(mocks.generateCampaignCreativeBrief).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        template: "just_listed",
        addressPublic: "Palermo Soho",
        amenities: ["Balcony", "Pool"],
      }),
      { providerFailureMode: "throw" },
    );
    expect(mocks.renderMarketingPoster).toHaveBeenCalledWith(
      expect.objectContaining({
        creative: expect.objectContaining({
          headline: "AI-selected launch angle",
          visualStyle: "editorial_luxury",
        }),
      }),
      { template: "just_listed", aspect: "1x1" },
    );
    const [post] = await db
      .select()
      .from(marketingPosts)
      .where(eq(marketingPosts.id, result.postId));
    expect(post?.generationMeta).toEqual(
      expect.objectContaining({
        creative: expect.objectContaining({
          headline: "AI-selected launch angle",
          featureBadge: "Balcony + pool",
        }),
        creativeBrief: { fallback: false, model: "test-model", costUsd: 0.01 },
        campaign: expect.objectContaining({
          campaignVersion: 2,
          recommendedVariantId: "recommended",
          variants: expect.arrayContaining([
            expect.objectContaining({
              id: "recommended",
              caption: "Fresh listing copy",
            }),
          ]),
        }),
      }),
    );
  });

  it("returns the existing package for the same requestId without double-spending", async () => {
    const user = await seedUser(2);
    const { listing } = await seedListing(user.id);
    const requestId = `req-${rnd()}`;

    const first = await generateMarketingPostAction({
      listingId: listing.id,
      template: "just_listed",
      aspects: ["1x1"],
      requestId,
    });
    const second = await generateMarketingPostAction({
      listingId: listing.id,
      template: "just_listed",
      aspects: ["1x1"],
      requestId,
    });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok)
      throw new Error("expected both calls to succeed");

    expect(second.postId).toBe(first.postId);
    expect(mocks.renderMarketingPoster).toHaveBeenCalledTimes(3);
    expect(mocks.putObject).toHaveBeenCalledTimes(3);
  });

  it("returns one successful package for concurrent calls with the same requestId", async () => {
    const user = await seedUser(2);
    const { listing } = await seedListing(user.id);
    const requestId = `req-${rnd()}`;
    let release!: () => void;
    const firstRenderStarted = new Promise<void>((resolve) => {
      release = resolve;
    });
    mocks.renderMarketingPoster.mockImplementation(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 25));
      return Buffer.from("png");
    });

    const firstPromise = generateMarketingPostAction({
      listingId: listing.id,
      template: "just_listed",
      aspects: ["1x1"],
      requestId,
    });
    await firstRenderStarted;
    const secondPromise = generateMarketingPostAction({
      listingId: listing.id,
      template: "just_listed",
      aspects: ["1x1"],
      requestId,
    });
    const [first, second] = await Promise.all([firstPromise, secondPromise]);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok)
      throw new Error("expected both calls to succeed");
    expect(second.postId).toBe(first.postId);
    await expect(
      db
        .select()
        .from(marketingPosts)
        .where(eq(marketingPosts.userId, user.id)),
    ).resolves.toHaveLength(1);
    expect(mocks.renderMarketingPoster).toHaveBeenCalledTimes(3);
    expect(mocks.putObject).toHaveBeenCalledTimes(3);
    expect(mocks.deleteObjects).not.toHaveBeenCalled();
  });

  it("returns generation_in_progress before expensive work when another process holds the user lock", async () => {
    const user = await seedUser(1);
    const { listing } = await seedListing(user.id);
    await db.insert(marketingGenerationLocks).values({
      userId: user.id,
      requestId: `other-${rnd()}`,
      lockedAt: new Date(),
    });

    const result = await generateMarketingPostAction({
      listingId: listing.id,
      template: "just_listed",
      aspects: ["1x1"],
      requestId: `req-${rnd()}`,
    });

    expect(result).toEqual({ ok: false, error: "generation_in_progress" });
    expect(mocks.generateCaption).not.toHaveBeenCalled();
    expect(mocks.generateCampaignCreativeBrief).not.toHaveBeenCalled();
    expect(mocks.renderMarketingPoster).not.toHaveBeenCalled();
    expect(mocks.putObject).not.toHaveBeenCalled();
  });

  it("returns upload_failed when R2 upload fails before any asset row exists", async () => {
    const user = await seedUser(1);
    const { listing } = await seedListing(user.id);
    const maliciousRequestId = `client-request\nOpaqueSecretA7B9C3D5`;
    const providerRequestId = "request-A7H4J9M2Q6W8X3Z5P";
    const providerExtendedRequestId = "Q7W9E2R4T6Y8U1I3O5P7A9S2D4F6G8H1";
    const userCopyMessage = "A sunlit home made for your next chapter";
    const uploadError = Object.assign(new Error(userCopyMessage), {
      name: "AccessDenied",
      $metadata: {
        httpStatusCode: 403,
        requestId: providerRequestId,
        extendedRequestId: providerExtendedRequestId,
        httpHeaders: { authorization: "Bearer secret-session-token" },
      },
      credentials: { secretAccessKey: "secret-r2-key" },
      signedUrl: "https://r2.example.test/object?X-Amz-Signature=secret",
      renderedPng: Buffer.from("private-rendered-png"),
      caption: "private caption copy",
      brandText: "private brand text",
    });
    mocks.putObject.mockRejectedValueOnce(uploadError);
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    try {
      const result = await generateMarketingPostAction({
        listingId: listing.id,
        template: "just_listed",
        aspects: ["1x1"],
        requestId: maliciousRequestId,
      });

      expect(result).toEqual({ ok: false, error: "upload_failed" });
      // All provider/render work is staged before the short deletion-fenced
      // persistence section; the first R2 failure still stops further writes.
      expect(mocks.renderMarketingPoster).toHaveBeenCalledTimes(3);
      expect(mocks.putObject).toHaveBeenCalledTimes(1);
      const objectKey = mocks.putObject.mock.calls[0]?.[0];
      expect(objectKey).toEqual(
        expect.stringMatching(/just_listed\.1x1\.png$/),
      );
      const postId = String(objectKey).split("/")[3];
      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(consoleError).toHaveBeenCalledWith({
        event: "marketing_asset_upload_failed",
        operation: "r2.putObject",
        postId,
        template: "just_listed",
        variantId: "recommended",
        aspect: "1x1",
        objectKey,
        error: {
          name: "AccessDenied",
          message: "Storage request was denied",
          httpStatusCode: 403,
          requestIdFingerprint: expect.stringMatching(/^[a-f0-9]{16}$/),
          extendedRequestIdFingerprint: expect.stringMatching(/^[a-f0-9]{16}$/),
        },
      });
      const serializedLog = JSON.stringify(consoleError.mock.calls);
      expect(serializedLog).not.toMatch(
        /secret|private|authorization|signature/i,
      );
      expect(serializedLog).not.toContain(maliciousRequestId);
      expect(serializedLog).not.toContain(providerRequestId);
      expect(serializedLog).not.toContain(providerExtendedRequestId);
      expect(serializedLog).not.toContain(userCopyMessage);
      expect(mocks.deleteObjects).toHaveBeenCalledWith([objectKey]);
      await expect(
        db
          .select()
          .from(marketingPosts)
          .where(eq(marketingPosts.userId, user.id)),
      ).resolves.toHaveLength(0);
      await expect(
        db
          .select()
          .from(marketingGenerationLocks)
          .where(eq(marketingGenerationLocks.userId, user.id)),
      ).resolves.toHaveLength(0);
    } finally {
      consoleError.mockRestore();
    }
  });

  it("returns render_failed without any external write when a later render fails", async () => {
    const user = await seedUser(1);
    const { listing } = await seedListing(user.id);
    const renderError = new Error("render failed");
    mocks.renderMarketingPoster
      .mockResolvedValueOnce(Buffer.from("png"))
      .mockRejectedValueOnce(renderError);
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    try {
      const result = await generateMarketingPostAction({
        listingId: listing.id,
        template: "just_listed",
        aspects: ["1x1", "9x16"],
        requestId: `req-${rnd()}`,
      });

      expect(result).toEqual({ ok: false, error: "render_failed" });
      expect(consoleError).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "marketing_poster_render_failed",
          template: "just_listed",
          userId: user.id,
          aspect: "9x16",
          error: expect.objectContaining({
            name: "Error",
            message: "render failed",
          }),
        }),
      );
      expect(mocks.putObject).not.toHaveBeenCalled();
      expect(mocks.deleteObjects).not.toHaveBeenCalled();
      await expect(
        db
          .select()
          .from(marketingPosts)
          .where(eq(marketingPosts.userId, user.id)),
      ).resolves.toHaveLength(0);
      expect(await db.select().from(marketingGenerationLocks)).toEqual([]);
    } finally {
      consoleError.mockRestore();
    }
  });

  it("quarantines an ambiguous marketing provider response and never calls it twice", async () => {
    const user = await seedUser(1);
    const requestId = `ambiguous-provider-${rnd()}`;
    mocks.generateCampaignCreativeBrief.mockRejectedValueOnce(
      new TypeError("provider response was lost"),
    );

    await expect(
      generateMarketingPostAction({
        template: "brand_card",
        aspects: ["1x1"],
        requestId,
        templateInputs: { brandHeadline: "Hi", brandCta: "Message me" },
      }),
    ).resolves.toEqual({ ok: false, error: "render_failed" });
    await expect(
      db
        .select()
        .from(marketingGenerationLocks)
        .where(eq(marketingGenerationLocks.userId, user.id)),
    ).resolves.toEqual([
      expect.objectContaining({
        requestId,
        providerStartedAt: expect.any(Date),
        providerOperation: "campaign_brief",
      }),
    ]);

    await expect(
      generateMarketingPostAction({
        template: "brand_card",
        aspects: ["1x1"],
        requestId,
        templateInputs: { brandHeadline: "Hi", brandCta: "Message me" },
      }),
    ).resolves.toEqual({ ok: false, error: "generation_in_progress" });
    expect(mocks.generateCampaignCreativeBrief).toHaveBeenCalledTimes(1);
  });

  it("persists the exact serial campaign copy operation that became ambiguous", async () => {
    const user = await seedUser(1);
    mocks.generateCampaignCopy.mockRejectedValueOnce(
      new TypeError("copy provider response was lost"),
    );

    await expect(
      generateMarketingPostAction({
        template: "brand_card",
        aspects: ["1x1"],
        requestId: `ambiguous-copy-${rnd()}`,
        templateInputs: { brandHeadline: "Hi", brandCta: "Message me" },
      }),
    ).resolves.toEqual({ ok: false, error: "render_failed" });

    await expect(
      db
        .select()
        .from(marketingGenerationLocks)
        .where(eq(marketingGenerationLocks.userId, user.id)),
    ).resolves.toEqual([
      expect.objectContaining({
        providerStage: "campaign_provider",
        providerOperation: "campaign_copy_recommended",
      }),
    ]);
    expect(mocks.generateCampaignCopy).toHaveBeenCalledTimes(1);
  });

  it("quarantines a lost premium-treatment response without refunding or retrying it", async () => {
    const user = await seedUser(1);
    const { listing } = await seedListing(user.id);
    const requestId = `ambiguous-touchup-${rnd()}`;
    mocks.touchupImage.mockRejectedValueOnce(
      new TypeError("provider response was lost"),
    );

    const input = {
      listingId: listing.id,
      template: "just_listed" as const,
      aspects: ["1x1" as const],
      requestId,
      imageTreatment: {
        mode: "apply" as const,
        preset: "marketing_clean" as const,
      },
    };
    await expect(generateMarketingPostAction(input)).resolves.toEqual({
      ok: false,
      error: "render_failed",
    });
    await expect(
      db
        .select()
        .from(marketingGenerationLocks)
        .where(eq(marketingGenerationLocks.userId, user.id)),
    ).resolves.toEqual([
      expect.objectContaining({
        requestId,
        providerStartedAt: expect.any(Date),
      }),
    ]);
    await expect(
      getMarketingGenerationOperatorStatus(user.id),
    ).resolves.toMatchObject({
      state: "recovery_required",
      generations: [{ state: "resolution_required" }],
    });

    await expect(generateMarketingPostAction(input)).resolves.toEqual({
      ok: false,
      error: "generation_in_progress",
    });
    expect(mocks.touchupImage).toHaveBeenCalledTimes(1);
  });

  it("reconciles an ambiguous touchup after confirmed failure and safely replays", async () => {
    const user = await seedUser(1);
    const { listing } = await seedListing(user.id);
    const requestId = `touchup-failure-${rnd()}`;
    mocks.touchupImage.mockRejectedValueOnce(new TypeError("lost response"));
    const input = {
      listingId: listing.id,
      template: "just_listed" as const,
      aspects: ["1x1" as const],
      requestId,
      imageTreatment: {
        mode: "apply" as const,
        preset: "marketing_clean" as const,
      },
    };
    await generateMarketingPostAction(input);
    const status = await getMarketingGenerationOperatorStatus(user.id);
    expect(status.generations[0]).toMatchObject({
      stage: "touchup_provider",
    });
    const pending = status.generations[0]!;
    await reconcileMarketingGenerationOperator({
      userId: user.id,
      generationReference: pending.generationReference,
      authorityEpoch: pending.authorityEpoch,
      leaseReference: pending.leaseReference,
      outcome: "confirmed_failure",
      reason: "Provider confirms the touchup request did not complete.",
      actor: { userId: randomUUID(), email: "operator@example.com" },
    });
    const [receipt] = await db
      .select()
      .from(marketingGenerationReconciliations)
      .where(eq(marketingGenerationReconciliations.userId, user.id));
    expect(receipt).toMatchObject({
      ambiguousStage: "touchup_provider",
      requestReference: expect.stringMatching(/^v2:[a-f0-9]{64}$/),
    });
    expect(
      JSON.stringify(receipt, (_key, value) =>
        typeof value === "bigint" ? value.toString() : value,
      ),
    ).not.toContain(requestId);

    await expect(generateMarketingPostAction(input)).resolves.toMatchObject({
      ok: true,
    });
    expect(mocks.touchupImage).toHaveBeenCalledTimes(2);
  });

  it("reconciles later campaign ambiguity after touchup when confirmed failed", async () => {
    const user = await seedUser(1);
    const { listing } = await seedListing(user.id);
    mocks.generateCampaignCreativeBrief.mockRejectedValueOnce(
      new TypeError("campaign response lost"),
    );
    await generateMarketingPostAction({
      listingId: listing.id,
      template: "just_listed",
      aspects: ["1x1"],
      requestId: `campaign-after-touchup-${rnd()}`,
      imageTreatment: { mode: "apply", preset: "marketing_clean" },
    });
    const status = await getMarketingGenerationOperatorStatus(user.id);
    expect(status.generations[0]).toMatchObject({
      stage: "campaign_provider",
      operation: "campaign_brief",
    });
    const pending = status.generations[0]!;
    const reconciliation = {
      userId: user.id,
      generationReference: pending.generationReference,
      authorityEpoch: pending.authorityEpoch,
      leaseReference: pending.leaseReference,
      outcome: "confirmed_failure" as const,
      reason: "Campaign provider confirms the later request did not complete.",
      actor: { userId: randomUUID(), email: "operator@example.com" },
    };
    await reconcileMarketingGenerationOperator(reconciliation);
    await expect(
      reconcileMarketingGenerationOperator(reconciliation),
    ).resolves.toEqual({ status: "already_reconciled" });
    const [receipt] = await db
      .select()
      .from(marketingGenerationReconciliations)
      .where(eq(marketingGenerationReconciliations.userId, user.id));
    expect(receipt).toMatchObject({
      ambiguousStage: "campaign_provider",
      ambiguousOperation: "campaign_brief",
    });
  });

  it("terminally dedupes a request after confirmed-success reconciliation", async () => {
    const user = await seedUser(1);
    const requestId = `confirmed-success-${rnd()}`;
    mocks.generateCampaignCreativeBrief.mockRejectedValueOnce(
      new TypeError("provider response was lost"),
    );
    const input = {
      template: "brand_card" as const,
      aspects: ["1x1" as const],
      requestId,
      templateInputs: { brandHeadline: "Hi", brandCta: "Message me" },
    };
    await expect(generateMarketingPostAction(input)).resolves.toEqual({
      ok: false,
      error: "render_failed",
    });
    const status = await getMarketingGenerationOperatorStatus(user.id);
    const generation = status.generations[0]!;
    await expect(
      reconcileMarketingGenerationOperator({
        userId: user.id,
        generationReference: generation.generationReference,
        authorityEpoch: generation.authorityEpoch,
        leaseReference: generation.leaseReference,
        outcome: "confirmed_success",
        reason: "Provider dashboard confirms the exact generation completed.",
        actor: { userId: randomUUID(), email: "operator@example.com" },
      }),
    ).resolves.toEqual({ status: "reconciled" });

    await expect(generateMarketingPostAction(input)).resolves.toEqual({
      ok: false,
      error: "generation_result_unavailable",
    });
    await expect(generateMarketingPostAction(input)).resolves.toEqual({
      ok: false,
      error: "generation_result_unavailable",
    });
    expect(mocks.generateCampaignCreativeBrief).toHaveBeenCalledTimes(1);
    expect(await db.select().from(marketingGenerationLocks)).toEqual([]);
    await expect(
      db
        .select()
        .from(marketingGenerationReconciliations)
        .where(eq(marketingGenerationReconciliations.userId, user.id)),
    ).resolves.toEqual([
      expect.objectContaining({ outcome: "confirmed_success" }),
    ]);
  });

  it("settles the exact marketing intent after a known provider rejection", async () => {
    const user = await seedUser(1);
    const providerError = Object.assign(new Error("provider status 400"), {
      status: 400,
    });
    mocks.generateCampaignCreativeBrief.mockRejectedValueOnce(providerError);
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    try {
      await expect(
        generateMarketingPostAction({
          template: "brand_card",
          aspects: ["1x1"],
          requestId: `known-provider-${rnd()}`,
          templateInputs: { brandHeadline: "Hi", brandCta: "Message me" },
        }),
      ).resolves.toEqual({ ok: false, error: "render_failed" });
      expect(mocks.generateCampaignCreativeBrief).toHaveBeenCalledTimes(1);
      expect(await db.select().from(marketingGenerationLocks)).toEqual([]);
      expect(consoleError).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "marketing_campaign_provider_failed",
          template: "brand_card",
          userId: user.id,
          disposition: "known_failure",
          error: expect.objectContaining({
            name: "Error",
            message: "provider status 400",
          }),
        }),
      );
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe("marketing post management actions", () => {
  it("rejects a schedule whose transition lock resolves after Viewer demotion", async () => {
    const user = await seedUser(0);
    const post = await seedPost(user.id);
    const { orgId, ownerId } = await makeCurrentUserAgent(user.id);
    const demotion = await beginViewerDemotion(user.id, orgId);
    const scheduling = scheduleMarketingPostAction({
      postId: post.id,
      scheduledAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    await waitUntilBlockedBy(demotion.pid);
    demotion.release();
    await demotion.done;

    await expect(scheduling).resolves.toEqual({
      ok: false,
      error: "viewer_read_only",
    });
    const [unchanged] = await db
      .select()
      .from(marketingPosts)
      .where(eq(marketingPosts.id, post.id));
    expect(unchanged?.status).toBe("ready");
  });

  it("does not record an event after Viewer demotion wins the transition", async () => {
    const user = await seedUser(0);
    const post = await seedPost(user.id);
    const { orgId, ownerId } = await makeCurrentUserAgent(user.id);
    const demotion = await beginViewerDemotion(user.id, orgId);
    const recording = recordMarketingPostEventAction({
      postId: post.id,
      event: "caption_copied",
    });
    await waitUntilBlockedBy(demotion.pid);
    demotion.release();
    await demotion.done;

    await expect(recording).resolves.toEqual({
      ok: false,
      error: "viewer_read_only",
    });
    await expect(
      db
        .select()
        .from(marketingEvents)
        .where(eq(marketingEvents.postId, post.id)),
    ).resolves.toHaveLength(0);
  });

  it("FIX B: blocks a read-only viewer from updating a caption (no write)", async () => {
    const user = await seedUser(0);
    const post = await seedPost(user.id);
    // A viewer's active-org role makes the shared viewerReadOnlyFail() guard trip.
    await makeCurrentUserViewer(user.id);

    const result = await updateMarketingPostCaptionAction({
      postId: post.id,
      caption: "Viewer edit attempt",
      hashtags: ["#nope"],
    });

    expect(result).toEqual({ ok: false, error: "viewer_read_only" });
    // The original caption is untouched.
    const [row] = await db
      .select()
      .from(marketingPosts)
      .where(eq(marketingPosts.id, post.id));
    expect(row?.caption).not.toBe("Viewer edit attempt");
  });

  it("FIX B: blocks a read-only viewer from regenerating a caption (no LLM spend)", async () => {
    const user = await seedUser(0);
    const post = await seedPost(user.id);
    await makeCurrentUserViewer(user.id);

    const result = await regenerateMarketingCaptionAction({ postId: post.id });

    expect(result).toEqual({ ok: false, error: "viewer_read_only" });
    // Guard runs before getAppAccess / the caption LLM path.
    expect(mocks.getAppAccess).not.toHaveBeenCalled();
  });

  it("updates caption and hashtags for the owner only", async () => {
    const user = await seedUser(0);
    const post = await seedPost(user.id);

    const result = await updateMarketingPostCaptionAction({
      postId: post.id,
      caption: "  Edited launch copy  ",
      hashtags: [" #edited ", "", "#homes"],
    });

    expect(result).toEqual({ ok: true });
    const [updated] = await db
      .select()
      .from(marketingPosts)
      .where(eq(marketingPosts.id, post.id));
    expect(updated?.caption).toBe("Edited launch copy");
    expect(updated?.hashtags).toEqual(["#edited", "#homes"]);
    expect(updated?.captionUpdatedAt).toBeInstanceOf(Date);
    const [event] = await db
      .select()
      .from(marketingEvents)
      .where(eq(marketingEvents.postId, post.id));
    expect(event).toMatchObject({
      event: "caption_updated",
      postId: post.id,
      template: "just_listed",
    });
    const [memory] = await db
      .select()
      .from(marketingBrandMemory)
      .where(eq(marketingBrandMemory.userId, user.id));
    expect(memory?.preferredHashtags).toEqual(["#edited", "#homes"]);
    expect(memory?.successfulPhrases).toEqual(["Edited launch copy"]);
  });

  it("rejects caption update for a post owned by another user", async () => {
    const owner = await seedUser(0);
    const post = await seedPost(owner.id);
    await seedUser(0);

    await expect(
      updateMarketingPostCaptionAction({
        postId: post.id,
        caption: "No access",
        hashtags: ["#nope"],
      }),
    ).resolves.toEqual({ ok: false, error: "post_not_found" });
  });

  it("returns typed errors for malformed caption update payloads", async () => {
    await expect(
      updateMarketingPostCaptionAction(null as never),
    ).resolves.toEqual({
      ok: false,
      error: "missing_required_field",
    });
    await expect(
      updateMarketingPostCaptionAction({
        postId: "not-a-uuid",
        caption: "Caption",
        hashtags: [],
      }),
    ).resolves.toEqual({ ok: false, error: "missing_required_field" });
    await expect(
      updateMarketingPostCaptionAction({
        postId: randomUUID(),
        caption: 123 as never,
        hashtags: [],
      }),
    ).resolves.toEqual({ ok: false, error: "missing_required_field" });
    await expect(
      updateMarketingPostCaptionAction({
        postId: randomUUID(),
        caption: "Caption",
        hashtags: "#bad" as never,
      }),
    ).resolves.toEqual({ ok: false, error: "missing_required_field" });
  });

  it("schedules, unschedules, and marks a post published", async () => {
    const user = await seedUser(0);
    const post = await seedPost(user.id);
    const scheduledAt = new Date(Date.now() + 86_400_000).toISOString();

    await expect(
      scheduleMarketingPostAction({ postId: post.id, scheduledAt }),
    ).resolves.toEqual({ ok: true });
    const [scheduled] = await db
      .select()
      .from(marketingPosts)
      .where(eq(marketingPosts.id, post.id));
    expect(scheduled?.status).toBe("scheduled");
    expect(scheduled?.scheduledAt?.toISOString()).toBe(scheduledAt);

    await expect(
      unscheduleMarketingPostAction({ postId: post.id }),
    ).resolves.toEqual({
      ok: true,
    });
    const [ready] = await db
      .select()
      .from(marketingPosts)
      .where(eq(marketingPosts.id, post.id));
    expect(ready?.status).toBe("ready");
    expect(ready?.scheduledAt).toBeNull();

    await expect(
      markMarketingPostPublishedAction({ postId: post.id }),
    ).resolves.toEqual({
      ok: true,
    });
    const [published] = await db
      .select()
      .from(marketingPosts)
      .where(eq(marketingPosts.id, post.id));
    expect(published?.status).toBe("published");
    expect(published?.publishedAt).toBeInstanceOf(Date);
    const events = await db
      .select()
      .from(marketingEvents)
      .where(eq(marketingEvents.postId, post.id));
    expect(events.map((event) => event.event)).toContain("post_published");
  });

  it("clears incompatible timestamps across lifecycle transitions", async () => {
    const user = await seedUser(0);
    const post = await seedPost(user.id, {
      status: "published",
      publishedAt: new Date(Date.now() - 60_000),
    });
    const scheduledAt = new Date(Date.now() + 86_400_000).toISOString();

    await expect(
      scheduleMarketingPostAction({ postId: post.id, scheduledAt }),
    ).resolves.toEqual({ ok: true });
    const [scheduled] = await db
      .select()
      .from(marketingPosts)
      .where(eq(marketingPosts.id, post.id));
    expect(scheduled?.status).toBe("scheduled");
    expect(scheduled?.publishedAt).toBeNull();
    expect(scheduled?.reminderSentAt).toBeNull();

    await db
      .update(marketingPosts)
      .set({ reminderSentAt: new Date() })
      .where(eq(marketingPosts.id, post.id));

    await expect(
      markMarketingPostPublishedAction({ postId: post.id }),
    ).resolves.toEqual({
      ok: true,
    });
    const [published] = await db
      .select()
      .from(marketingPosts)
      .where(eq(marketingPosts.id, post.id));
    expect(published?.status).toBe("published");
    expect(published?.publishedAt).toBeInstanceOf(Date);
    expect(published?.scheduledAt).toBeNull();
    expect(published?.reminderSentAt).toBeNull();

    await expect(
      unscheduleMarketingPostAction({ postId: post.id }),
    ).resolves.toEqual({
      ok: true,
    });
    const [ready] = await db
      .select()
      .from(marketingPosts)
      .where(eq(marketingPosts.id, post.id));
    expect(ready?.status).toBe("ready");
    expect(ready?.scheduledAt).toBeNull();
    expect(ready?.reminderSentAt).toBeNull();
    expect(ready?.publishedAt).toBeNull();
  });

  it("clears scheduled metadata when archiving a scheduled post", async () => {
    const user = await seedUser(0);
    const post = await seedPost(user.id, {
      status: "scheduled",
      scheduledAt: new Date(Date.now() + 86_400_000),
      reminderSentAt: new Date(),
    });

    await expect(
      archiveMarketingPostAction({ postId: post.id }),
    ).resolves.toEqual({
      ok: true,
    });

    const [archived] = await db
      .select()
      .from(marketingPosts)
      .where(eq(marketingPosts.id, post.id));
    expect(archived?.status).toBe("archived");
    expect(archived?.scheduledAt).toBeNull();
    expect(archived?.reminderSentAt).toBeNull();
    const events = await db
      .select()
      .from(marketingEvents)
      .where(eq(marketingEvents.postId, post.id));
    expect(events.map((event) => event.event)).toContain("post_archived");
  });

  it("rejects invalid schedule dates and missing owned posts", async () => {
    const owner = await seedUser(0);
    const post = await seedPost(owner.id);
    await seedUser(0);

    await expect(
      scheduleMarketingPostAction({ postId: post.id, scheduledAt: "bad-date" }),
    ).resolves.toEqual({ ok: false, error: "missing_required_field" });
    await expect(
      scheduleMarketingPostAction({
        postId: post.id,
        scheduledAt: new Date(Date.now() - 86_400_000).toISOString(),
      }),
    ).resolves.toEqual({ ok: false, error: "missing_required_field" });
    await expect(
      scheduleMarketingPostAction({
        postId: post.id,
        scheduledAt: new Date(Date.now() + 86_400_000).toISOString(),
      }),
    ).resolves.toEqual({ ok: false, error: "post_not_found" });
  });

  it("returns typed errors for malformed lifecycle payloads", async () => {
    await expect(scheduleMarketingPostAction(null as never)).resolves.toEqual({
      ok: false,
      error: "missing_required_field",
    });
    await expect(
      scheduleMarketingPostAction({
        postId: randomUUID(),
        scheduledAt: 123 as never,
      }),
    ).resolves.toEqual({ ok: false, error: "missing_required_field" });
    await expect(unscheduleMarketingPostAction(null as never)).resolves.toEqual(
      {
        ok: false,
        error: "missing_required_field",
      },
    );
    await expect(
      markMarketingPostPublishedAction({ postId: 123 as never }),
    ).resolves.toEqual({
      ok: false,
      error: "missing_required_field",
    });
    await expect(
      archiveMarketingPostAction({ postId: "not-a-uuid" }),
    ).resolves.toEqual({
      ok: false,
      error: "missing_required_field",
    });
    await expect(archiveMarketingPostAction({} as never)).resolves.toEqual({
      ok: false,
      error: "missing_required_field",
    });
  });

  it("regenerates a caption without spending a post credit", async () => {
    const user = await seedUser(1);
    const post = await seedPost(user.id, {
      template: "open_house",
      language: "en",
      templateInputs: { openHouseWhen: "Saturday 2 PM" },
      listingSnapshot: {
        label: "Palermo Soho",
        addressPublic: "Palermo Soho",
        price: "$350,000",
        stats: { beds: 3, baths: 2, m2: 120 },
        propertyType: "apartment",
      },
    });
    mocks.generateCaption.mockResolvedValueOnce({
      caption: "New AI caption",
      hashtags: ["#new", "#caption"],
      meta: { fallback: false, model: "test-model", costUsd: 0.01 },
    });

    const result = await regenerateMarketingCaptionAction({ postId: post.id });

    expect(result).toEqual({
      ok: true,
      caption: "New AI caption",
      hashtags: ["#new", "#caption"],
    });
    const [updated] = await db
      .select()
      .from(marketingPosts)
      .where(eq(marketingPosts.id, post.id));
    expect(updated?.caption).toBe("New AI caption");
    expect(updated?.hashtags).toEqual(["#new", "#caption"]);
    expect(updated?.captionUpdatedAt).toBeInstanceOf(Date);
    expect(updated?.generationMeta).toEqual(
      expect.objectContaining({
        lastCaptionRegeneratedAt: expect.any(String),
        caption: { fallback: false, model: "test-model", costUsd: 0.01 },
      }),
    );
    const [event] = await db
      .select()
      .from(marketingEvents)
      .where(eq(marketingEvents.postId, post.id));
    expect(event).toMatchObject({
      event: "caption_regenerated",
      postId: post.id,
    });
    expect(mocks.generateCaption).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        template: "open_house",
        addressPublic: "Palermo Soho",
        price: "$350,000",
        templateInputs: { openHouseWhen: "Saturday 2 PM" },
      }),
    );
  });

  it("rate-limits repeated caption regeneration without LLM cost", async () => {
    const user = await seedUser(1);
    const post = await seedPost(user.id, {
      generationMeta: {
        lastCaptionRegeneratedAt: new Date().toISOString(),
      },
    });

    await expect(
      regenerateMarketingCaptionAction({ postId: post.id }),
    ).resolves.toEqual({
      ok: false,
      error: "rate_limited",
    });

    expect(mocks.generateCaption).not.toHaveBeenCalled();
  });

  it("reclaims an exact-token stale caption reservation that never reached the provider", async () => {
    const user = await seedUser(1);
    const staleToken = randomUUID();
    const staleAt = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    const post = await seedPost(user.id, {
      generationMeta: {
        lastCaptionRegeneratedAt: staleAt,
        captionRegenerationToken: staleToken,
        captionRegenerationState: "reserved",
        captionRegenerationReservedAt: staleAt,
      },
    });

    await expect(
      regenerateMarketingCaptionAction({ postId: post.id }),
    ).resolves.toMatchObject({ ok: true });
    expect(mocks.generateCaption).toHaveBeenCalledTimes(1);
    const [updated] = await db
      .select({ generationMeta: marketingPosts.generationMeta })
      .from(marketingPosts)
      .where(eq(marketingPosts.id, post.id));
    expect(updated?.generationMeta).toEqual(
      expect.objectContaining({
        captionRegenerationToken: expect.not.stringMatching(staleToken),
        captionRegenerationState: "completed",
      }),
    );
  });

  it("uses the legacy reservation timestamp as the lease clock during rollout", async () => {
    const user = await seedUser(1);
    const legacyReservedAt = new Date(Date.now() - 7 * 60 * 1000).toISOString();
    const post = await seedPost(user.id, {
      generationMeta: {
        lastCaptionRegeneratedAt: legacyReservedAt,
        captionRegenerationToken: randomUUID(),
        captionRegenerationState: "reserved",
      },
    });

    await expect(
      regenerateMarketingCaptionAction({ postId: post.id }),
    ).resolves.toEqual({ ok: false, error: "rate_limited" });
    expect(mocks.generateCaption).not.toHaveBeenCalled();
  });

  it("allows only one concurrent caption regeneration through the LLM", async () => {
    const user = await seedUser(1);
    const post = await seedPost(user.id);
    mocks.generateCaption.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return {
        caption: "Concurrent caption",
        hashtags: ["#one"],
        meta: { fallback: false, model: "test-model", costUsd: 0.01 },
      };
    });

    const results = await Promise.all([
      regenerateMarketingCaptionAction({ postId: post.id }),
      regenerateMarketingCaptionAction({ postId: post.id }),
    ]);

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([
      { ok: false, error: "rate_limited" },
    ]);
    expect(mocks.generateCaption).toHaveBeenCalledTimes(1);
  });

  it("rechecks caption authority at provider start and settles the denied reservation", async () => {
    const user = await seedUser(1);
    const post = await seedPost(user.id);
    const { orgId, ownerId } = await makeCurrentUserAgent(user.id);
    mocks.onMemoryRead = async () => {
      await reassignCurrentTeamWorkToOwner(user.id, orgId);
      await db
        .update(orgMembers)
        .set({ role: "viewer" })
        .where(
          and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, user.id)),
        );
      mocks.onMemoryRead = null;
    };

    await expect(
      regenerateMarketingCaptionAction({ postId: post.id }),
    ).resolves.toEqual({ ok: false, error: "viewer_read_only" });
    expect(mocks.generateCaption).not.toHaveBeenCalled();
    const [updated] = await db
      .select({ generationMeta: marketingPosts.generationMeta })
      .from(marketingPosts)
      .where(eq(marketingPosts.id, post.id));
    expect(updated?.generationMeta).toEqual(
      expect.objectContaining({ captionRegenerationState: "known_failure" }),
    );
  });

  it("keeps an ambiguous caption provider intent and never calls the LLM twice", async () => {
    const user = await seedUser(1);
    const post = await seedPost(user.id);
    mocks.generateCaption.mockRejectedValueOnce(
      new Error("provider response was lost"),
    );

    await expect(
      regenerateMarketingCaptionAction({ postId: post.id }),
    ).resolves.toEqual({ ok: false, error: "save_failed" });
    const [afterAmbiguous] = await db
      .select({ generationMeta: marketingPosts.generationMeta })
      .from(marketingPosts)
      .where(eq(marketingPosts.id, post.id));
    expect(afterAmbiguous?.generationMeta).toEqual(
      expect.objectContaining({
        captionRegenerationToken: expect.any(String),
        captionRegenerationState: "provider_in_flight",
      }),
    );

    await db
      .update(marketingPosts)
      .set({
        generationMeta: {
          ...(afterAmbiguous?.generationMeta ?? {}),
          lastCaptionRegeneratedAt: new Date(
            Date.now() - 10 * 60 * 1000,
          ).toISOString(),
        },
      })
      .where(eq(marketingPosts.id, post.id));
    await expect(
      regenerateMarketingCaptionAction({ postId: post.id }),
    ).resolves.toEqual({ ok: false, error: "rate_limited" });
    expect(mocks.generateCaption).toHaveBeenCalledTimes(1);
  });

  it("settles an exact caption token after a known provider rejection", async () => {
    const user = await seedUser(1);
    const post = await seedPost(user.id);
    mocks.generateCaption.mockRejectedValueOnce(
      Object.assign(new Error("provider status 400"), { status: 400 }),
    );

    await expect(
      regenerateMarketingCaptionAction({ postId: post.id }),
    ).resolves.toEqual({ ok: false, error: "save_failed" });
    const [updated] = await db
      .select({ generationMeta: marketingPosts.generationMeta })
      .from(marketingPosts)
      .where(eq(marketingPosts.id, post.id));
    expect(updated?.generationMeta).toEqual(
      expect.objectContaining({ captionRegenerationState: "known_failure" }),
    );
  });

  it("returns typed errors for malformed regenerate and duplicate payloads", async () => {
    await expect(
      regenerateMarketingCaptionAction(null as never),
    ).resolves.toEqual({
      ok: false,
      error: "missing_required_field",
    });
    await expect(
      regenerateMarketingCaptionAction({ postId: 123 as never }),
    ).resolves.toEqual({
      ok: false,
      error: "missing_required_field",
    });
    await expect(
      regenerateMarketingCaptionAction({ postId: "not-a-uuid" }),
    ).resolves.toEqual({
      ok: false,
      error: "missing_required_field",
    });
    await expect(duplicateMarketingPostAction(null as never)).resolves.toEqual({
      ok: false,
      error: "missing_required_field",
    });
    await expect(
      duplicateMarketingPostAction({
        postId: "not-a-uuid",
        requestId: `dup-${rnd()}`,
      }),
    ).resolves.toEqual({ ok: false, error: "missing_required_field" });
    await expect(
      duplicateMarketingPostAction({ postId: randomUUID(), requestId: "" }),
    ).resolves.toEqual({ ok: false, error: "missing_required_field" });
  });

  it("rejects high-risk actions for another user without LLM, rendering, or spending", async () => {
    const owner = await seedUser(2);
    const post = await seedPost(owner.id);
    await seedUser(2);

    await expect(
      regenerateMarketingCaptionAction({ postId: post.id }),
    ).resolves.toEqual({
      ok: false,
      error: "post_not_found",
    });
    await expect(
      duplicateMarketingPostAction({
        postId: post.id,
        requestId: `dup-${rnd()}`,
      }),
    ).resolves.toEqual({ ok: false, error: "post_not_found" });
    await expect(
      unscheduleMarketingPostAction({ postId: post.id }),
    ).resolves.toEqual({
      ok: false,
      error: "post_not_found",
    });
    await expect(
      markMarketingPostPublishedAction({ postId: post.id }),
    ).resolves.toEqual({
      ok: false,
      error: "post_not_found",
    });
    await expect(
      archiveMarketingPostAction({ postId: post.id }),
    ).resolves.toEqual({
      ok: false,
      error: "post_not_found",
    });

    expect(mocks.generateCaption).not.toHaveBeenCalled();
    expect(mocks.renderMarketingPoster).not.toHaveBeenCalled();
  });

  it("duplicates a post package by rendering a new package and spending one post credit", async () => {
    const user = await seedUser(2);
    const { listing } = await seedListing(user.id);
    const post = await seedPost(user.id, {
      listingId: listing.id,
      template: "open_house",
      templateInputs: { openHouseWhen: "Saturday 2 PM" },
      caption: "Reusable copy",
      hashtags: ["#reuse"],
    });
    await db.insert(marketingPostAssets).values({
      postId: post.id,
      aspect: "9x16",
      r2Key: `users/${user.id}/marketing/${post.id}/open_house.9x16.png`,
      width: 1080,
      height: 1920,
    });

    const result = await duplicateMarketingPostAction({
      postId: post.id,
      requestId: `dup-${rnd()}`,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    expect(result.postId).not.toBe(post.id);
    const renderedAssets = await db
      .select()
      .from(marketingPostAssets)
      .where(eq(marketingPostAssets.postId, result.postId));
    expect(renderedAssets.map((asset) => asset.aspect).sort()).toEqual([
      "1x1",
      "9x16",
    ]);
    const [duplicated] = await db
      .select()
      .from(marketingPosts)
      .where(eq(marketingPosts.id, result.postId));
    expect(duplicated?.template).toBe("open_house");
    expect(duplicated?.templateInputs).toEqual({
      openHouseWhen: "Saturday 2 PM",
    });
    expect(mocks.renderMarketingPoster).toHaveBeenCalled();
  });

  it("archives a post", async () => {
    const user = await seedUser(0);
    const post = await seedPost(user.id);

    await expect(
      archiveMarketingPostAction({ postId: post.id }),
    ).resolves.toEqual({
      ok: true,
    });

    const [archived] = await db
      .select()
      .from(marketingPosts)
      .where(eq(marketingPosts.id, post.id));
    expect(archived?.status).toBe("archived");
  });

  it("records copy/download/share gestures for owned posts only", async () => {
    const owner = await seedUser(0);
    const post = await seedPost(owner.id);

    await expect(
      recordMarketingPostEventAction({
        postId: post.id,
        event: "caption_copied",
        metadata: { surface: "ready_package", aspect: "1x1" },
      }),
    ).resolves.toEqual({ ok: true });
    await expect(
      recordMarketingPostEventAction({
        postId: post.id,
        event: "variant_selected",
        metadata: {
          variantId: "direct",
          visualStyle: "direct_response",
          angle: "price_first",
        },
      }),
    ).resolves.toEqual({ ok: true });
    await expect(
      recordMarketingPostEventAction({
        postId: post.id,
        event: "campaign_downloaded",
        metadata: {
          variantId: "direct",
          count: 2,
          aspects: ["1x1", "9x16"],
        },
      }),
    ).resolves.toEqual({ ok: true });

    const events = await db
      .select()
      .from(marketingEvents)
      .where(eq(marketingEvents.postId, post.id));
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          event: "caption_copied",
          template: "just_listed",
          metadata: { surface: "ready_package", aspect: "1x1" },
        }),
        expect.objectContaining({
          event: "variant_selected",
          template: "just_listed",
          metadata: {
            variantId: "direct",
            visualStyle: "direct_response",
            angle: "price_first",
          },
        }),
        expect.objectContaining({
          event: "campaign_downloaded",
          template: "just_listed",
          metadata: {
            variantId: "direct",
            count: 2,
            aspects: ["1x1", "9x16"],
          },
        }),
      ]),
    );
    await seedUser(0);
    await expect(
      recordMarketingPostEventAction({
        postId: post.id,
        event: "asset_downloaded",
      }),
    ).resolves.toEqual({ ok: false, error: "post_not_found" });
    await expect(
      recordMarketingPostEventAction({
        postId: post.id,
        event: "opportunity_dismissed" as never,
      }),
    ).resolves.toEqual({ ok: false, error: "missing_required_field" });
  });

  it("records opportunity dismissals for owned listings and brand opportunities", async () => {
    const user = await seedUser(0);
    const { listing } = await seedListing(user.id);

    await expect(
      dismissMarketingOpportunityAction({
        listingId: listing.id,
        opportunityType: "promote_video",
      }),
    ).resolves.toEqual({ ok: true });
    await expect(
      dismissMarketingOpportunityAction({
        listingId: null,
        opportunityType: "brand_authority",
      }),
    ).resolves.toEqual({ ok: true });

    const events = await db
      .select()
      .from(marketingEvents)
      .where(eq(marketingEvents.userId, user.id));
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          listingId: listing.id,
          event: "opportunity_dismissed",
          opportunityType: "promote_video",
        }),
        expect.objectContaining({
          listingId: null,
          event: "opportunity_dismissed",
          opportunityType: "brand_authority",
        }),
      ]),
    );
  });

  it("does not dismiss opportunities for another user listing", async () => {
    const owner = await seedUser(0);
    const { listing } = await seedListing(owner.id);
    await seedUser(0);

    await expect(
      dismissMarketingOpportunityAction({
        listingId: listing.id,
        opportunityType: "promote_video",
      }),
    ).resolves.toEqual({ ok: false, error: "listing_not_found" });
  });
});

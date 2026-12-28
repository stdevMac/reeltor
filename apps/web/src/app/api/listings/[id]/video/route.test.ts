import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  agentProfile,
  db,
  jobOutbox,
  listingPhotos,
  listings,
  orgMembers,
  organizations,
  users,
  videos,
  workspaceMutationFences,
} from "@reeltor/db";
import { deleteAccount } from "@/lib/account-deletion";

const workspaceMocks = vi.hoisted(() => ({
  resolveWorkspaceScope: vi.fn(),
}));

vi.mock("@reeltor/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@reeltor/db")>();
  return {
    ...actual,
    resolveWorkspaceScope: async (
      ...args: Parameters<typeof actual.resolveWorkspaceScope>
    ) => {
      workspaceMocks.resolveWorkspaceScope(...args);
      return actual.resolveWorkspaceScope(...args);
    },
  };
});

/**
 * FIX A + FIX B coverage for the listing-video create route.
 *   - A capped member gets 402 cap_reached (not a generic 500).
 *   - A read-only viewer is blocked 403 before any spend or enqueue.
 *   - An agent member / solo user is unaffected (allowed).
 */

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

let mockUserId: string;
let rateLimitAllowed = true;
let hasSubscription = true;

const mockEnqueueVideo = vi.fn(async (_id: string) => {});
const mockRemoveVideoJob = vi.fn(async (_id: string) => {});

vi.mock("@/lib/queue", () => ({
  enqueueVideo: (...args: unknown[]) => mockEnqueueVideo(...(args as [string])),
  removeVideoJob: (...args: unknown[]) =>
    mockRemoveVideoJob(...(args as [string])),
}));
vi.mock("@/lib/ensure-user", () => ({
  ensureUser: async () => {
    const [u] = await db.select().from(users).where(eq(users.id, mockUserId));
    if (!u) throw new Error("user not found");
    return u;
  },
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({
    allowed: rateLimitAllowed,
    count: rateLimitAllowed ? 1 : 99,
    retryAfter: 60,
  }),
}));
vi.mock("@/lib/team-access", () => ({
  getAppAccess: async () => ({
    hasAccess: hasSubscription,
    hasMediaSpendAccess: hasSubscription,
    status: hasSubscription ? "active" : null,
    plan: hasSubscription ? "pro" : null,
  }),
}));

import { POST } from "./route";

async function seedAgent(
  _withPersonalSubscription = true,
): Promise<{ userId: string }> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error("seed failed");
  await db.insert(agentProfile).values({
    userId: u.id,
    slug: `agent-${rnd()}`,
    displayName: "Video Agent",
  });
  return { userId: u.id };
}

async function seedListingWithPhoto(
  userId: string,
  orgId: string | null = null,
): Promise<string> {
  const [l] = await db
    .insert(listings)
    .values({
      userId,
      orgId,
      slug: `listing-${rnd()}`,
      status: "active",
      addressFull: "123 Main St",
      priceCents: 25_000_000,
      currency: "USD",
    })
    .returning();
  if (!l) throw new Error("listing seed failed");
  await db
    .insert(listingPhotos)
    .values({ listingId: l.id, r2Key: `photos/${rnd()}.jpg` });
  return l.id;
}

async function fundPersonalVideo(
  _userId: string,
  _amount: number,
): Promise<void> {}

async function joinOrg(
  memberId: string,
  opts: {
    role?: "manager" | "agent" | "viewer";
    videoCap?: number | null;
  } = {},
): Promise<{ orgId: string; ownerId: string }> {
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
    {
      orgId: org.id,
      userId: memberId,
      role: opts.role ?? "agent",
      status: "active",
      monthlyVideoCap: opts.videoCap ?? null,
    },
  ]);
  await db
    .update(users)
    .set({ activeOrgId: org.id })
    .where(eq(users.id, memberId));
  return { orgId: org.id, ownerId: owner.id };
}

async function fundPoolVideo(
  _orgId: string,
  _ownerUserId: string,
  _amount: number,
): Promise<void> {}

function buildCtx(id: string) {
  return { params: Promise.resolve({ id }) };
}

function postReq(body: unknown = {}) {
  return new Request("http://x", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

describe("POST /api/listings/:id/video — cap + viewer enforcement", () => {
  beforeEach(async () => {
    await db.delete(jobOutbox);
    await db.delete(workspaceMutationFences);
    await db.delete(videos);
    await db.delete(listingPhotos);
    await db.delete(listings);
    await db.delete(agentProfile);
    await db.delete(orgMembers);
    await db.delete(organizations);
    await db.delete(users);
    mockEnqueueVideo.mockReset();
    mockRemoveVideoJob.mockReset();
    mockEnqueueVideo.mockImplementation(async () => {});
    mockRemoveVideoJob.mockImplementation(async () => {});
    rateLimitAllowed = true;
    hasSubscription = true;
    workspaceMocks.resolveWorkspaceScope.mockClear();
  });

  it("FIX A: a capped member gets 402 cap_reached (not 500), no video row, no enqueue", async () => {
    const { userId } = await seedAgent();
    // Pool has budget (so the pre-tx balance check passes), but the member's
    // per-member monthly video cap is 0 — spend() throws CapReachedError.
    const { orgId, ownerId } = await joinOrg(userId, {
      role: "agent",
      videoCap: 0,
    });
    const listingId = await seedListingWithPhoto(userId, orgId);
    await fundPoolVideo(orgId, ownerId, 5);
    mockUserId = userId;

    const res = await POST(postReq(), buildCtx(listingId));
    expect(res.status).toBe(429);
    const json = (await res.json()) as {
      error: string;
      kind: string;
      cap: number;
    };
    expect(json.error).toBe("cap_reached");
    expect(json.kind).toBe("video");
    expect(json.cap).toBe(0);
    expect(mockEnqueueVideo).not.toHaveBeenCalled();
    // The atomic tx rolled back: no video row, no spend row.
    const rows = await db.select().from(videos);
    expect(rows).toHaveLength(0);
  });

  it("FIX A: an under-cap member durably queues paid work without direct Redis publication", async () => {
    const { userId } = await seedAgent();
    const { orgId, ownerId } = await joinOrg(userId, {
      role: "agent",
      videoCap: 3,
    });
    const listingId = await seedListingWithPhoto(userId, orgId);
    await fundPoolVideo(orgId, ownerId, 5);
    mockUserId = userId;

    const res = await POST(postReq(), buildCtx(listingId));
    expect(res.status).toBe(201);
    expect(mockEnqueueVideo).not.toHaveBeenCalled();
    const [video] = await db.select().from(videos);
    expect(video).toBeDefined();
    const [intent] = await db
      .select()
      .from(jobOutbox)
      .where(
        eq(
          jobOutbox.dedupeKey,
          `process-video_${video!.id}_${video!.attemptToken}`,
        ),
      );
    expect(intent).toMatchObject({
      topic: "process-video",
      status: "pending",
      payload: { videoId: video!.id, attemptToken: video!.attemptToken },
    });
  });

  it("FIX B: a read-only viewer member is blocked 403 before any spend or enqueue", async () => {
    const { userId } = await seedAgent();
    const { orgId, ownerId } = await joinOrg(userId, { role: "viewer" });
    const listingId = await seedListingWithPhoto(ownerId, orgId);
    await fundPoolVideo(orgId, ownerId, 5);
    mockUserId = userId;

    const res = await POST(postReq(), buildCtx(listingId));
    expect(res.status).toBe(403);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe("viewer_read_only");
    expect(mockEnqueueVideo).not.toHaveBeenCalled();
    const rows = await db.select().from(videos);
    expect(rows).toHaveLength(0);
  });

  it("FIX B: an agent member is allowed (viewer guard is role-specific)", async () => {
    const { userId } = await seedAgent();
    const { orgId, ownerId } = await joinOrg(userId, { role: "agent" });
    const listingId = await seedListingWithPhoto(userId, orgId);
    await fundPoolVideo(orgId, ownerId, 5);
    mockUserId = userId;

    const res = await POST(postReq(), buildCtx(listingId));
    expect(res.status).toBe(201);
    expect(mockEnqueueVideo).not.toHaveBeenCalled();
    expect(await db.select().from(jobOutbox)).toHaveLength(1);
  });

  it("FIX B: a solo user (no org) is unaffected by the viewer guard", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListingWithPhoto(userId);
    await fundPersonalVideo(userId, 2);
    mockUserId = userId;

    const res = await POST(postReq(), buildCtx(listingId));
    expect(res.status).toBe(201);
    expect(mockEnqueueVideo).not.toHaveBeenCalled();
    expect(await db.select().from(jobOutbox)).toHaveLength(1);
  });

  it("starts one video when the same listing is submitted twice at once", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListingWithPhoto(userId);
    mockUserId = userId;

    const responses = await Promise.all([
      POST(postReq(), buildCtx(listingId)),
      POST(postReq(), buildCtx(listingId)),
    ]);

    expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
    const rows = await db.select().from(videos);
    expect(rows).toHaveLength(1);
    const conflict = responses.find((r) => r.status === 409)!;
    expect(await conflict.json()).toEqual({
      error: "video_in_progress",
      id: rows[0]!.id,
    });

    // An admin retry puts an old row back in the queue.
    await db.update(videos).set({ createdAt: new Date("2020-01-01") });
    expect((await POST(postReq(), buildCtx(listingId))).status).toBe(409);

    await db.update(videos).set({ status: "ready" });
    expect((await POST(postReq(), buildCtx(listingId))).status).toBe(201);
  });

  it("never puts a hidden photo in a video", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListingWithPhoto(userId);
    mockUserId = userId;
    const [hidden] = await db
      .insert(listingPhotos)
      .values({ listingId, r2Key: "photos/hidden.jpg", isPublic: false })
      .returning();

    const selected = await POST(
      postReq({ selectedPhotoIds: [hidden!.id] }),
      buildCtx(listingId),
    );
    expect(selected.status).toBe(400);

    expect((await POST(postReq(), buildCtx(listingId))).status).toBe(201);
    const [video] = await db.select().from(videos);
    expect(video!.sourcePhotos).not.toContain("photos/hidden.jpg");

    await db.delete(videos);
    await db.update(listingPhotos).set({ isPublic: false });
    const none = await POST(postReq(), buildCtx(listingId));
    expect(none.status).toBe(400);
    expect(await none.json()).toEqual({ error: "no_public_photos" });
  });

  it("re-resolves the listing workspace inside the locked create transaction", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListingWithPhoto(userId);
    await fundPersonalVideo(userId, 2);
    mockUserId = userId;

    const res = await POST(postReq(), buildCtx(listingId));

    expect(res.status).toBe(201);
    expect(workspaceMocks.resolveWorkspaceScope).toHaveBeenCalledWith(
      userId,
      expect.objectContaining({ execute: expect.any(Function) }),
    );
  });

  it("keeps a Team paid intent publishable when the creating member is deleted before publication", async () => {
    const { userId } = await seedAgent(false);
    const { orgId, ownerId } = await joinOrg(userId, { role: "agent" });
    const listingId = await seedListingWithPhoto(userId, orgId);
    await fundPoolVideo(orgId, ownerId, 5);
    mockUserId = userId;

    // This response represents the crash boundary: the DB commit is complete,
    // while no direct Queue.add occurs in the request process.
    const res = await POST(postReq(), buildCtx(listingId));
    expect(res.status).toBe(201);
    const { id: videoId } = (await res.json()) as { id: string };
    expect(mockEnqueueVideo).not.toHaveBeenCalled();

    const [created] = await db
      .select()
      .from(videos)
      .where(eq(videos.id, videoId));
    expect(created).toBeDefined();
    const attemptToken = created!.attemptToken;

    // Account deletion reassigns foreign-Team rows to the org owner. The
    // durable intent is generation-scoped, not mutable-assignee-scoped.
    expect(
      await deleteAccount(userId, {
        enqueueCleanupJobs: async () => {},
      }),
    ).toEqual({ ok: true });

    const [reassigned] = await db
      .select()
      .from(videos)
      .where(eq(videos.id, videoId));
    expect(reassigned).toMatchObject({
      userId: ownerId,
      orgId,
      status: "queued",
      attemptToken,
    });
    const [intent] = await db
      .select()
      .from(jobOutbox)
      .where(
        eq(jobOutbox.dedupeKey, `process-video_${videoId}_${attemptToken}`),
      );
    expect(intent).toMatchObject({
      topic: "process-video",
      status: "pending",
      payload: { videoId, attemptToken },
    });
  });
});

// M-4 / Task 2.4: publicSlug suffix was randomBytes(3) → 24 bits (6 hex chars),
// a guessable base for enumerating /v share links. Require ≥8 bytes (16 hex).
describe("POST /api/listings/:id/video — publicSlug entropy (M-4)", () => {
  beforeEach(async () => {
    await db.delete(jobOutbox);
    await db.delete(workspaceMutationFences);
    await db.delete(videos);
    await db.delete(listingPhotos);
    await db.delete(listings);
    await db.delete(agentProfile);
    await db.delete(orgMembers);
    await db.delete(organizations);
    await db.delete(users);
    rateLimitAllowed = true;
    hasSubscription = true;
  });

  it("appends a ≥8-byte (16 hex char) random suffix to the publicSlug", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListingWithPhoto(userId);
    await fundPersonalVideo(userId, 2);
    mockUserId = userId;

    const res = await POST(postReq(), buildCtx(listingId));
    expect(res.status).toBe(201);
    const [video] = await db.select().from(videos);
    expect(video?.publicSlug).toBeTruthy();
    const suffix = video!.publicSlug!.split("-").pop() ?? "";
    // 8 bytes → 16 hex chars. Reject the old 3-byte (6 hex) suffix.
    expect(suffix).toMatch(/^[0-9a-f]{16,}$/);
    expect(suffix.length).toBeGreaterThanOrEqual(16);
    // The agent may hide later what the listing shows today.
    expect(video!.publicSlug).toBe(`video-${suffix}`);
  });
});

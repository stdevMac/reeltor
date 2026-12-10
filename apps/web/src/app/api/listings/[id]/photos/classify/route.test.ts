import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asc, eq } from "drizzle-orm";
import {
  agentProfile,
  conversations,
  db,
  jobOutbox,
  leads,
  listingPhotos,
  listings,
  matchScores,
  mediaAiDisclosures,
  messages,
  organizations,
  orgMembers,
  photoClassificationUsage,
  users,
  workspaceMutationFences,
} from "@reeltor/db";

// Paid-AI guard coverage for /api/listings/:id/photos/classify. classifyPhoto
// is paid Gemini-vision; we never call it for real here — it's mocked, and the
// guard tests assert it is NOT reached at all.

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

let mockUserId: string;

// Paid-AI guards: allow by default; individual tests flip these to assert the
// 429 / 402 short-circuits land before any R2 presign or classifyPhoto call.
let rateLimitAllowed = true;
let beforeRateLimit: (() => Promise<void>) | null = null;

// Typed signature (key, ttl) so mock.calls carries the r2Key — a test asserts
// the route downloaded exactly the FIRST 30 photos by orderIndex.
const mockPublicDownload = vi.fn(
  async (key: string, _ttl: number) =>
    `https://example.test/${encodeURIComponent(key)}`,
);
const mockClassifyPhoto = vi.fn(async (_url: string) => "bedroom");

vi.mock("@reeltor/storage-notify/r2", () => ({
  publicDownload: (...args: unknown[]) =>
    mockPublicDownload(...(args as [string, number])),
}));
vi.mock("@reeltor/media/classify-photo", () => ({
  PhotoClassificationError: class PhotoClassificationError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
  classifyPhoto: (...args: unknown[]) =>
    mockClassifyPhoto(...(args as [string])),
}));
vi.mock("@/lib/ensure-user", () => ({
  ensureUser: async () => {
    const [u] = await db.select().from(users).where(eq(users.id, mockUserId));
    if (!u) throw new Error("user not found");
    return u;
  },
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => {
    await beforeRateLimit?.();
    return {
      allowed: rateLimitAllowed,
      count: rateLimitAllowed ? 1 : 99,
      retryAfter: 60,
    };
  },
}));
// Keep the request-boundary check permissive in this suite so the Viewer test
// proves the transaction's live authority check, rather than the preflight.
vi.mock("@/lib/org-context", () => ({
  assertNotViewer: async () => ({}),
  ViewerReadOnlyError: class ViewerReadOnlyError extends Error {},
}));

import { POST } from "./route";

async function seedAgent(): Promise<{ userId: string }> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error("seed failed");
  await db.insert(agentProfile).values({
    userId: u.id,
    slug: `agent-${rnd()}`,
    displayName: "Classify Agent",
  });
  return { userId: u.id };
}

async function seedListing(userId: string): Promise<string> {
  const [l] = await db
    .insert(listings)
    .values({
      userId,
      slug: `listing-${rnd()}`,
      status: "active",
      addressFull: "123 Main St",
    })
    .returning();
  if (!l) throw new Error("listing seed failed");
  return l.id;
}

function buildCtx(id: string) {
  return { params: Promise.resolve({ id }) };
}

async function resetClassifyFixtures(): Promise<void> {
  await db.delete(jobOutbox);
  await db.delete(workspaceMutationFences);
  await db.delete(matchScores);
  await db.delete(leads);
  await db.delete(messages);
  await db.delete(conversations);
  // Listings (Team-assigned work) before org_members: migration 0080's
  // enforce_no_assigned_team_work_on_member_removal rejects membership
  // removal while listings still reference the member+org pair. Leaving
  // that pair behind after the last test poisons the next suite.
  await db.delete(listingPhotos);
  await db.delete(listings);
  await db.delete(mediaAiDisclosures);
  await db.delete(photoClassificationUsage);
  await db.delete(agentProfile);
  await db.update(users).set({ activeOrgId: null });
  // Delete the parent first: FK cascade from organization deletion is the
  // supported full workspace teardown and clears membership safely.
  await db.delete(organizations);
  await db.delete(orgMembers);
  await db.delete(users);
}

describe("POST /api/listings/:id/photos/classify", () => {
  beforeEach(async () => {
    await resetClassifyFixtures();
    mockPublicDownload.mockClear();
    mockClassifyPhoto.mockReset();
    mockClassifyPhoto.mockImplementation(async (_url: string) => "bedroom");
    rateLimitAllowed = true;
    beforeRateLimit = null;
  });

  // End-of-file hygiene: the Viewer fence test leaves a Team-scoped listing
  // + org_members pair; without afterEach the next suite inherits it.
  afterEach(async () => {
    await resetClassifyFixtures();
  });

  it("returns 404 for a listing the caller does not own", async () => {
    const a = await seedAgent();
    const b = await seedAgent();
    const listingId = await seedListing(b.userId);
    mockUserId = a.userId; // caller A, listing belongs to B

    const res = await POST(
      new Request("http://x", { method: "POST" }),
      buildCtx(listingId),
    );
    expect(res.status).toBe(404);
    expect(mockClassifyPhoto).not.toHaveBeenCalled();
  });

  it("returns 429 (no paid work) when the per-user rate limit is exceeded", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    await db.insert(listingPhotos).values({ listingId, r2Key: "k/1.jpg" });
    mockUserId = userId;
    rateLimitAllowed = false;

    const res = await POST(
      new Request("http://x", { method: "POST" }),
      buildCtx(listingId),
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe("rate_limited");
    // Gate fires before any R2 presign or Gemini-vision call.
    expect(mockPublicDownload).not.toHaveBeenCalled();
    expect(mockClassifyPhoto).not.toHaveBeenCalled();
  });

  it("durably queues only the first 30 by orderIndex without inline provider work", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    // 35 photos inserted in SHUFFLED insertion order, but each tagged with a
    // distinct orderIndex. The route must classify the first 30 by orderIndex
    // (0..29) regardless of insertion/storage order — without an explicit
    // ORDER BY, Postgres' implementation-defined order made the kept 30
    // arbitrary, silently leaving some early photos unclassified.
    const orderIndexes = Array.from({ length: 35 }, (_, i) => i);
    // Deterministic shuffle (reverse) so insertion order != orderIndex order.
    const insertionOrder = [...orderIndexes].reverse();
    for (const idx of insertionOrder) {
      await db.insert(listingPhotos).values({
        listingId,
        r2Key: `k/${idx}.jpg`,
        orderIndex: idx,
      });
    }
    mockUserId = userId;

    const res = await POST(
      new Request("http://x", { method: "POST" }),
      buildCtx(listingId),
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({
      queued: 30,
      classified: 0,
      failed: 0,
    });
    expect(mockPublicDownload).not.toHaveBeenCalled();
    expect(mockClassifyPhoto).not.toHaveBeenCalled();

    const photos = await db
      .select({
        id: listingPhotos.id,
        orderIndex: listingPhotos.orderIndex,
        roomTag: listingPhotos.roomTag,
        classificationStatus: listingPhotos.classificationStatus,
      })
      .from(listingPhotos)
      .where(eq(listingPhotos.listingId, listingId))
      .orderBy(asc(listingPhotos.orderIndex));
    expect(photos.every((p) => p.roomTag === null)).toBe(true);
    expect(photos.every((p) => p.classificationStatus === "pending")).toBe(
      true,
    );

    const events = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.topic, "classify-photo"));
    expect(events).toHaveLength(30);
    const photoById = new Map(photos.map((p) => [p.id, p.orderIndex]));
    expect(
      events
        .map((event) =>
          photoById.get((event.payload as { photoId: string }).photoId),
        )
        .sort((a, b) => (a ?? 0) - (b ?? 0)),
    ).toEqual(orderIndexes.slice(0, 30));
  });

  it("resumes failed photos once, skips classified photos, and dedupes a concurrent-style repeat", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    const [failed, classified] = await db
      .insert(listingPhotos)
      .values([
        {
          listingId,
          r2Key: "k/fail.jpg",
          orderIndex: 0,
          classificationStatus: "failed",
          classificationError: "classification_provider_unavailable",
        },
        {
          listingId,
          r2Key: "k/pass.jpg",
          orderIndex: 1,
          classificationStatus: "classified",
          roomTag: "bedroom",
        },
      ])
      .returning();
    if (!failed || !classified) throw new Error("photo seed failed");
    mockUserId = userId;

    const first = await POST(
      new Request("http://x", { method: "POST" }),
      buildCtx(listingId),
    );
    const second = await POST(
      new Request("http://x", { method: "POST" }),
      buildCtx(listingId),
    );
    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    expect(await first.json()).toMatchObject({ queued: 1 });
    expect(await second.json()).toMatchObject({ queued: 0 });
    expect(mockPublicDownload).not.toHaveBeenCalled();
    expect(mockClassifyPhoto).not.toHaveBeenCalled();

    const rows = await db
      .select({
        r2Key: listingPhotos.r2Key,
        roomTag: listingPhotos.roomTag,
        classificationStatus: listingPhotos.classificationStatus,
        classificationError: listingPhotos.classificationError,
      })
      .from(listingPhotos)
      .where(eq(listingPhotos.listingId, listingId));
    expect(rows.find((row) => row.r2Key === "k/fail.jpg")).toMatchObject({
      roomTag: null,
      classificationStatus: "pending",
      classificationError: null,
    });
    expect(rows.find((row) => row.r2Key === "k/pass.jpg")).toMatchObject({
      roomTag: "bedroom",
      classificationStatus: "classified",
      classificationError: null,
    });
    const events = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.topic, "classify-photo"));
    expect(events).toHaveLength(1);
    expect(events[0]?.dedupeKey).toBe(`classify-photo_${failed.id}_g2`);
    expect(events[0]?.payload).toMatchObject({
      photoId: failed.id,
      listingId,
      classificationGeneration: 2,
    });
  });

  it("redrives a pending photo whose only durable generation terminal-failed", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    const [photo] = await db.insert(listingPhotos).values({
      listingId,
      r2Key: "k/stranded.jpg",
      classificationStatus: "pending",
    }).returning();
    if (!photo) throw new Error("photo seed failed");
    await db.insert(jobOutbox).values({
      topic: "classify-photo",
      dedupeKey: `classify-photo_${photo.id}`,
      payload: { photoId: photo.id, userId, orgId: null, listingId },
      status: "failed",
      attempts: 8,
      lastError: "redis unavailable",
      availableAt: new Date(),
    });
    mockUserId = userId;

    const res = await POST(
      new Request("http://x", { method: "POST" }),
      buildCtx(listingId),
    );

    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ queued: 1 });
    const events = await db.select().from(jobOutbox)
      .where(eq(jobOutbox.topic, "classify-photo"));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      status: "pending",
      attempts: 0,
      dedupeKey: `classify-photo_${photo.id}`,
    });
    expect(events[0]?.payload).toMatchObject({
      photoId: photo.id,
      classificationGeneration: 1,
    });
  });

  it("keeps a live claim exclusive and advances an expired crash claim exactly once", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    const [live, expired] = await db
      .insert(listingPhotos)
      .values([
        {
          listingId,
          r2Key: "k/live-claim.jpg",
          orderIndex: 0,
          classificationClaimToken: randomUUID(),
          classificationClaimProtocolVersion: 2,
          classificationClaimExpiresAt: new Date("2099-01-01T00:00:00Z"),
        },
        {
          listingId,
          r2Key: "k/expired-claim.jpg",
          orderIndex: 1,
          classificationClaimToken: randomUUID(),
          classificationClaimProtocolVersion: 2,
          classificationClaimExpiresAt: new Date("2000-01-01T00:00:00Z"),
        },
      ])
      .returning();
    if (!live || !expired) throw new Error("photo seed failed");
    await db.insert(jobOutbox).values([
      {
        topic: "classify-photo",
        dedupeKey: `classify-photo_${live.id}`,
        payload: {
          photoId: live.id,
          userId,
          orgId: null,
          listingId,
          classificationGeneration: 1,
        },
        status: "failed",
        attempts: 8,
        availableAt: new Date(),
      },
      {
        topic: "classify-photo",
        dedupeKey: `classify-photo_${expired.id}`,
        payload: {
          photoId: expired.id,
          userId,
          orgId: null,
          listingId,
          classificationGeneration: 1,
        },
        status: "published",
        attempts: 1,
        availableAt: new Date(),
      },
    ]);
    mockUserId = userId;

    const res = await POST(
      new Request("http://x", { method: "POST" }),
      buildCtx(listingId),
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ queued: 1 });

    const rows = await db
      .select({
        id: listingPhotos.id,
        generation: listingPhotos.classificationGeneration,
        claimToken: listingPhotos.classificationClaimToken,
      })
      .from(listingPhotos)
      .where(eq(listingPhotos.listingId, listingId));
    expect(rows.find((row) => row.id === live.id)).toMatchObject({
      generation: 1,
      claimToken: live.classificationClaimToken,
    });
    expect(rows.find((row) => row.id === expired.id)).toMatchObject({
      generation: 2,
      claimToken: null,
    });
    const events = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.topic, "classify-photo"));
    expect(events.find((event) => event.dedupeKey === `classify-photo_${live.id}`))
      .toMatchObject({ status: "failed" });
    expect(events.filter((event) => event.dedupeKey === `classify-photo_${expired.id}_g2`))
      .toHaveLength(1);
  });

  it("quarantines an expired provider-started claim instead of advancing its generation", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    const attemptToken = randomUUID();
    const [photo] = await db
      .insert(listingPhotos)
      .values({
        listingId,
        r2Key: "k/provider-outcome-unknown.jpg",
        classificationClaimToken: attemptToken,
        classificationClaimProtocolVersion: 2,
        classificationClaimExpiresAt: new Date("2000-01-01T00:00:00Z"),
        classificationProviderState: "in_flight",
        classificationProviderAttemptToken: attemptToken,
        classificationProviderStartedAt: new Date("2000-01-01T00:00:00Z"),
      })
      .returning();
    if (!photo) throw new Error("photo seed failed");
    mockUserId = userId;

    const res = await POST(
      new Request("http://x", { method: "POST" }),
      buildCtx(listingId),
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ queued: 0 });

    const [persisted] = await db
      .select()
      .from(listingPhotos)
      .where(eq(listingPhotos.id, photo.id));
    expect(persisted).toMatchObject({
      classificationStatus: "failed",
      classificationGeneration: 1,
      classificationProviderState: "outcome_unknown",
      classificationError: "classification_outcome_unknown",
      classificationClaimToken: null,
    });
    const generationTwo = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.dedupeKey, `classify-photo_${photo.id}_g2`));
    expect(generationTwo).toHaveLength(0);
  });

  it("finalizes a stranded recorded result on user retry without a provider replay or new generation", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    const attemptToken = randomUUID();
    const [photo] = await db
      .insert(listingPhotos)
      .values({
        listingId,
        r2Key: "k/recorded-result.jpg",
        classificationGeneration: 4,
        classificationProviderState: "result_recorded",
        classificationProviderAttemptToken: attemptToken,
        classificationProviderStartedAt: new Date("2026-01-01T00:00:00Z"),
        classificationProviderResult: "kitchen",
      })
      .returning();
    if (!photo) throw new Error("photo seed failed");
    mockUserId = userId;

    const res = await POST(
      new Request("http://x", { method: "POST" }),
      buildCtx(listingId),
    );

    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({
      queued: 0,
      classified: 1,
      failed: 0,
    });
    expect(mockPublicDownload).not.toHaveBeenCalled();
    expect(mockClassifyPhoto).not.toHaveBeenCalled();
    const [persisted] = await db
      .select()
      .from(listingPhotos)
      .where(eq(listingPhotos.id, photo.id));
    expect(persisted).toMatchObject({
      classificationStatus: "classified",
      classificationGeneration: 4,
      classificationProviderState: "succeeded",
      classificationProviderAttemptToken: attemptToken,
      classificationProviderResult: "kitchen",
      roomTag: "kitchen",
    });
    expect(await db.select().from(jobOutbox)).toHaveLength(0);
  });

  it("denies a live Viewer inside the locked scheduling transaction", async () => {
    const owner = await seedAgent();
    const viewer = await seedAgent();
    const [org] = await db
      .insert(organizations)
      .values({
        name: "Viewer Classify Team",
        slug: `viewer-classify-${rnd()}`,
        ownerUserId: owner.userId,
      })
      .returning();
    if (!org) throw new Error("org seed failed");
    await db.insert(orgMembers).values([
      {
        orgId: org.id,
        userId: owner.userId,
        role: "manager",
        status: "active",
      },
      {
        orgId: org.id,
        userId: viewer.userId,
        role: "agent",
        status: "active",
      },
    ]);
    const listingId = await seedListing(viewer.userId);
    await db.insert(listingPhotos).values({ listingId, r2Key: "k/viewer.jpg" });
    mockUserId = viewer.userId;
    beforeRateLimit = async () => {
      await db
        .update(listings)
        .set({ userId: owner.userId, orgId: org.id })
        .where(eq(listings.id, listingId));
      await db
        .update(users)
        .set({ activeOrgId: org.id })
        .where(eq(users.id, viewer.userId));
      await db
        .update(orgMembers)
        .set({ role: "viewer" })
        .where(eq(orgMembers.userId, viewer.userId));
      beforeRateLimit = null;
    };

    const res = await POST(
      new Request("http://x", { method: "POST" }),
      buildCtx(listingId),
    );

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "viewer_read_only" });
    expect(await db.select().from(jobOutbox)).toEqual([]);
  });
});

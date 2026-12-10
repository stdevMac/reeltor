import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import {
  agentProfile,
  conversations,
  dataCleanupJobs,
  db,
  jobOutbox,
  leads,
  listingPhotos,
  listings,
  matchScores,
  messages,
  organizations,
  orgMembers,
  users,
  workspaceMutationFences,
} from "@reeltor/db";

// D-c / Lane 3 Task 4: deleting a photo must enqueue durable R2 cleanup for
// both the original r2Key and the touchedUpR2Key derivative — not just drop
// the DB row. Enqueue is atomic with the delete.

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

let mockUserId: string;
const testUserIds: string[] = [];
const testListingIds: string[] = [];
const testOrgIds: string[] = [];

vi.mock("@/lib/ensure-user", () => ({
  ensureUser: async () => {
    const [u] = await db.select().from(users).where(eq(users.id, mockUserId));
    if (!u) throw new Error("user not found");
    return u;
  },
}));
vi.mock("@/lib/org-context", () => ({
  assertNotViewer: async () => ({}),
  ViewerReadOnlyError: class ViewerReadOnlyError extends Error {},
}));

import { DELETE, PATCH } from "./route";

async function seedAgent(): Promise<{ userId: string }> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error("seed failed");
  testUserIds.push(u.id);
  await db.insert(agentProfile).values({
    userId: u.id,
    slug: `agent-${rnd()}`,
    displayName: "Photo Agent",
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
  testListingIds.push(l.id);
  return l.id;
}

function buildCtx(id: string, photoId: string) {
  return { params: Promise.resolve({ id, photoId }) };
}

async function cleanupTestRows(): Promise<void> {
    await db.delete(jobOutbox);
    await db.delete(workspaceMutationFences);
    await db.delete(dataCleanupJobs);
    await db.delete(matchScores);
    await db.delete(leads);
    await db.delete(messages);
    await db.delete(conversations);
    if (testListingIds.length > 0) {
      await db
        .delete(listingPhotos)
        .where(inArray(listingPhotos.listingId, testListingIds));
      await db.delete(listings).where(inArray(listings.id, testListingIds));
    }
    if (testUserIds.length > 0) {
      await db
        .delete(agentProfile)
        .where(inArray(agentProfile.userId, testUserIds));
      await db
        .update(users)
        .set({ activeOrgId: null })
        .where(inArray(users.id, testUserIds));
    }
    if (testOrgIds.length > 0) {
      await db
        .delete(organizations)
        .where(inArray(organizations.id, testOrgIds));
    }
    if (testUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, testUserIds));
    }
    testUserIds.length = 0;
    testListingIds.length = 0;
    testOrgIds.length = 0;
}

describe("/api/listings/:id/photos/:photoId", () => {
  beforeEach(async () => {
    await cleanupTestRows();
  });

  afterAll(cleanupTestRows);

  it.each([
    {
      label: "not_started",
      values: {},
    },
    {
      label: "active claim",
      values: {
        classificationClaimToken: randomUUID(),
        classificationClaimProtocolVersion: 2,
        classificationClaimExpiresAt: new Date("2099-01-01T00:00:00Z"),
      },
    },
    {
      label: "in_flight",
      values: (() => {
        const attemptToken = randomUUID();
        return {
          classificationClaimToken: attemptToken,
          classificationClaimProtocolVersion: 2,
          classificationClaimExpiresAt: new Date("2099-01-01T00:00:00Z"),
          classificationProviderState: "in_flight",
          classificationProviderAttemptToken: attemptToken,
          classificationProviderStartedAt: new Date(),
        };
      })(),
    },
    {
      label: "result_recorded",
      values: (() => {
        const attemptToken = randomUUID();
        return {
          classificationClaimToken: attemptToken,
          classificationClaimProtocolVersion: 2,
          classificationClaimExpiresAt: new Date("2099-01-01T00:00:00Z"),
          classificationProviderState: "result_recorded",
          classificationProviderAttemptToken: attemptToken,
          classificationProviderStartedAt: new Date(),
          classificationProviderResult: "kitchen",
        };
      })(),
    },
    {
      label: "outcome_unknown",
      values: {
        classificationStatus: "failed",
        classificationError: "classification_outcome_unknown",
        classificationProviderState: "outcome_unknown",
        classificationProviderAttemptToken: randomUUID(),
        classificationProviderStartedAt: new Date(),
      },
    },
  ])(
    "atomically applies a manual room tag from $label without scheduling paid work",
    async ({ values }) => {
      const { userId } = await seedAgent();
      const listingId = await seedListing(userId);
      const [photo] = await db
        .insert(listingPhotos)
        .values({
          listingId,
          r2Key: `uploads/${userId}/${randomUUID()}.jpg`,
          ...values,
        })
        .returning();
      if (!photo) throw new Error("photo seed failed");
      mockUserId = userId;
      const generationBefore = photo.classificationGeneration;
      const outboxBefore = await db.select().from(jobOutbox);

      const response = await PATCH(
        new Request("http://x", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ roomTag: "bedroom" }),
        }),
        buildCtx(listingId, photo.id),
      );

      expect(response.status).toBe(200);
      const [persisted] = await db
        .select()
        .from(listingPhotos)
        .where(eq(listingPhotos.id, photo.id));
      expect(persisted).toMatchObject({
        roomTag: "bedroom",
        classificationStatus: "classified",
        classificationGeneration: generationBefore,
        classificationError: null,
        classificationClaimToken: null,
        classificationClaimProtocolVersion: null,
        classificationClaimExpiresAt: null,
        classificationProviderState: "not_started",
        classificationProviderAttemptToken: null,
        classificationProviderStartedAt: null,
        classificationProviderResult: null,
      });
      expect(persisted?.classifiedAt).toBeInstanceOf(Date);
      expect(await db.select().from(jobOutbox)).toEqual(outboxBefore);
    },
  );

  it("treats clearing a manual room tag as unclassified instead of a classified null", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    const [photo] = await db
      .insert(listingPhotos)
      .values({
        listingId,
        r2Key: `uploads/${userId}/${randomUUID()}.jpg`,
        roomTag: "bedroom",
        classificationStatus: "classified",
        classifiedAt: new Date(),
      })
      .returning();
    if (!photo) throw new Error("photo seed failed");
    mockUserId = userId;

    const response = await PATCH(
      new Request("http://x", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ roomTag: null }),
      }),
      buildCtx(listingId, photo.id),
    );

    expect(response.status).toBe(200);
    const [persisted] = await db
      .select()
      .from(listingPhotos)
      .where(eq(listingPhotos.id, photo.id));
    expect(persisted).toMatchObject({
      roomTag: null,
      classificationStatus: "pending",
      classificationError: null,
      classificationProviderState: "not_started",
      classifiedAt: null,
    });
  });

  it("rejects a manual room tag outside the supported classification vocabulary", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    const [photo] = await db
      .insert(listingPhotos)
      .values({
        listingId,
        r2Key: `uploads/${userId}/${randomUUID()}.jpg`,
      })
      .returning();
    if (!photo) throw new Error("photo seed failed");
    mockUserId = userId;

    const response = await PATCH(
      new Request("http://x", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ roomTag: "attic" }),
      }),
      buildCtx(listingId, photo.id),
    );

    expect(response.status).toBe(400);
    const [persisted] = await db
      .select()
      .from(listingPhotos)
      .where(eq(listingPhotos.id, photo.id));
    expect(persisted).toMatchObject({
      roomTag: null,
      classificationStatus: "pending",
    });
  });

  it("enqueues original + touched-up keys and removes the row atomically", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    const [photo] = await db
      .insert(listingPhotos)
      .values({
        listingId,
        r2Key: `uploads/${userId}/original.jpg`,
        touchedUpR2Key: `users/${userId}/listings/${listingId}/photos/${rnd()}.touchup.jpg`,
      })
      .returning();
    if (!photo) throw new Error("photo seed failed");
    mockUserId = userId;

    const res = await DELETE(
      new Request("http://x", { method: "DELETE" }),
      buildCtx(listingId, photo.id),
    );
    expect(res.status).toBe(200);

    const remaining = await db
      .select()
      .from(listingPhotos)
      .where(eq(listingPhotos.id, photo.id));
    expect(remaining).toHaveLength(0);

    const jobs = await db
      .select()
      .from(dataCleanupJobs)
      .where(eq(dataCleanupJobs.userIdSnapshot, userId));
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.kind).toBe("r2_delete");
    expect(jobs[0]?.status).toBe("pending");
    const keys = (jobs[0]?.payload as { keys: string[] }).keys;
    expect(keys).toContain(`uploads/${userId}/original.jpg`);
    expect(keys).toContain(photo.touchedUpR2Key);
  });

  it("enqueues a single original key when there is no touched-up derivative", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    const [photo] = await db
      .insert(listingPhotos)
      .values({ listingId, r2Key: `uploads/${userId}/only.jpg` })
      .returning();
    if (!photo) throw new Error("photo seed failed");
    mockUserId = userId;

    const res = await DELETE(
      new Request("http://x", { method: "DELETE" }),
      buildCtx(listingId, photo.id),
    );
    expect(res.status).toBe(200);
    const jobs = await db
      .select()
      .from(dataCleanupJobs)
      .where(eq(dataCleanupJobs.userIdSnapshot, userId));
    expect(jobs).toHaveLength(1);
    expect((jobs[0]?.payload as { keys: string[] }).keys).toEqual([
      `uploads/${userId}/only.jpg`,
    ]);
  });

  it("does not enqueue cleanup when the caller does not own the listing", async () => {
    const a = await seedAgent();
    const b = await seedAgent();
    const listingId = await seedListing(b.userId);
    const [photo] = await db
      .insert(listingPhotos)
      .values({ listingId, r2Key: `uploads/${b.userId}/victim.jpg` })
      .returning();
    if (!photo) throw new Error("photo seed failed");
    mockUserId = a.userId;

    const res = await DELETE(
      new Request("http://x", { method: "DELETE" }),
      buildCtx(listingId, photo.id),
    );
    expect(res.status).toBe(404);
    // Row survives — not the caller's to delete.
    const remaining = await db
      .select()
      .from(listingPhotos)
      .where(eq(listingPhotos.id, photo.id));
    expect(remaining).toHaveLength(1);
    const jobs = await db.select().from(dataCleanupJobs);
    expect(jobs).toHaveLength(0);
  });

  it("denies live Viewer authority inside both PATCH and DELETE transactions", async () => {
    const owner = await seedAgent();
    const viewer = await seedAgent();
    const [org] = await db
      .insert(organizations)
      .values({
        name: "Photo Viewer Team",
        slug: `photo-viewer-${rnd()}`,
        ownerUserId: owner.userId,
      })
      .returning();
    if (!org) throw new Error("org seed failed");
    testOrgIds.push(org.id);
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
        role: "viewer",
        status: "active",
      },
    ]);
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(eq(users.id, viewer.userId));
    const listingId = await seedListing(owner.userId);
    await db
      .update(listings)
      .set({ orgId: org.id })
      .where(eq(listings.id, listingId));
    const [photo] = await db
      .insert(listingPhotos)
      .values({
        listingId,
        r2Key: `uploads/${viewer.userId}/viewer.jpg`,
        caption: "unchanged",
      })
      .returning();
    if (!photo) throw new Error("photo seed failed");
    mockUserId = viewer.userId;

    const patch = await PATCH(
      new Request("http://x", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ caption: "forbidden" }),
      }),
      buildCtx(listingId, photo.id),
    );
    const remove = await DELETE(
      new Request("http://x", { method: "DELETE" }),
      buildCtx(listingId, photo.id),
    );

    expect(patch.status).toBe(403);
    expect(await patch.json()).toEqual({ error: "viewer_read_only" });
    expect(remove.status).toBe(403);
    expect(await remove.json()).toEqual({ error: "viewer_read_only" });
    const [unchanged] = await db
      .select()
      .from(listingPhotos)
      .where(eq(listingPhotos.id, photo.id));
    expect(unchanged?.caption).toBe("unchanged");
    expect(await db.select().from(dataCleanupJobs)).toEqual([]);
  });

  describe("PATCH touchedUpR2Key revert", () => {
    async function seedListingWithPhoto(opts: {
      touchedUpR2Key: string | null;
    }) {
      const { userId } = await seedAgent();
      const listingId = await seedListing(userId);
      const [photo] = await db
        .insert(listingPhotos)
        .values({
          listingId,
          r2Key: `uploads/${userId}/original.jpg`,
          touchedUpR2Key: opts.touchedUpR2Key,
        })
        .returning();
      if (!photo) throw new Error("photo seed failed");
      mockUserId = userId;
      return { userId, listingId, photo };
    }

    it("clears touchedUpR2Key and queues the derivative for cleanup", async () => {
      const { userId } = await seedAgent();
      const listingId = await seedListing(userId);
      const touchupKey = `users/${userId}/listings/${listingId}/photos/${rnd()}.touchup.jpg`;
      const [photo] = await db
        .insert(listingPhotos)
        .values({
          listingId,
          r2Key: `uploads/${userId}/original.jpg`,
          touchedUpR2Key: touchupKey,
        })
        .returning();
      if (!photo) throw new Error("photo seed failed");
      mockUserId = userId;
      const before = photo.touchedUpR2Key!;

      const res = await PATCH(
        new Request("http://t/", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ touchedUpR2Key: null }),
        }),
        { params: Promise.resolve({ id: listingId, photoId: photo.id }) },
      );
      expect(res.status).toBe(200);

      const [row] = await db
        .select({
          touchedUpR2Key: listingPhotos.touchedUpR2Key,
          r2Key: listingPhotos.r2Key,
        })
        .from(listingPhotos)
        .where(eq(listingPhotos.id, photo.id));
      expect(row?.touchedUpR2Key).toBeNull();
      // The ORIGINAL must survive the revert.
      expect(row?.r2Key).toBe(photo.r2Key);

      const cleanup = await db
        .select({ payload: dataCleanupJobs.payload })
        .from(dataCleanupJobs)
        .where(eq(dataCleanupJobs.userIdSnapshot, userId));
      const keys = cleanup.flatMap(
        (c) => (c.payload as { keys?: string[] }).keys ?? [],
      );
      expect(keys).toContain(before);
    });

    it("rejects a non-null touchedUpR2Key (revert is the only allowed write)", async () => {
      const { listingId, photo } = await seedListingWithPhoto({
        touchedUpR2Key: null,
      });
      const res = await PATCH(
        new Request("http://t/", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ touchedUpR2Key: "users/other/evil.jpg" }),
        }),
        { params: Promise.resolve({ id: listingId, photoId: photo.id }) },
      );
      expect(res.status).toBe(400);
    });
  });
});

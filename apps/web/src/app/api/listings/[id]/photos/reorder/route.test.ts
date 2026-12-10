import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asc, eq, inArray } from "drizzle-orm";
import {
  agentProfile,
  db,
  listingPhotos,
  listings,
  organizations,
  orgMembers,
  users,
  workspaceMutationFences,
} from "@reeltor/db";

// L11: PATCH /api/listings/:id/photos/reorder must require the submitted
// photoIds to be a FULL permutation of the listing's current photos. A partial
// submit previously set orderIndex=i only on the supplied ids and left omitted
// photos at their old (now-colliding) index — gallery + 5-photo video select
// ORDER BY orderIndex with no tiebreaker, so collisions are non-deterministic.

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
  UnauthenticatedError: class UnauthenticatedError extends Error {},
}));
vi.mock("@/lib/org-context", () => ({
  assertNotViewer: async () => ({}),
  ViewerReadOnlyError: class ViewerReadOnlyError extends Error {},
}));

import { PATCH } from "./route";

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
    displayName: "Reorder Agent",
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

/** Seed `n` photos with orderIndex 0..n-1; return ids in that order. */
async function seedPhotos(listingId: string, n: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const [p] = await db
      .insert(listingPhotos)
      .values({ listingId, r2Key: `k/${i}.jpg`, orderIndex: i })
      .returning();
    if (!p) throw new Error("photo seed failed");
    ids.push(p.id);
  }
  return ids;
}

function buildCtx(id: string) {
  return { params: Promise.resolve({ id }) };
}

function patchReq(photoIds: string[]): Request {
  return new Request("http://x", {
    method: "PATCH",
    body: JSON.stringify({ photoIds }),
    headers: { "content-type": "application/json" },
  });
}

async function cleanupTestRows(): Promise<void> {
    await db.delete(workspaceMutationFences);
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

describe("PATCH /api/listings/:id/photos/reorder", () => {
  beforeEach(async () => {
    await cleanupTestRows();
  });

  afterAll(cleanupTestRows);

  it("rejects a partial submit (not a full permutation) with 400 and does not mutate", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    const ids = await seedPhotos(listingId, 4); // orderIndex 0,1,2,3
    mockUserId = userId;

    // Submit only 2 of the 4 ids — a partial reorder.
    const res = await PATCH(patchReq([ids[1]!, ids[0]!]), buildCtx(listingId));
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe("invalid_order");

    // Nothing changed: orderIndex stays the original contiguous 0..3.
    const rows = await db
      .select({ id: listingPhotos.id, orderIndex: listingPhotos.orderIndex })
      .from(listingPhotos)
      .where(eq(listingPhotos.listingId, listingId))
      .orderBy(asc(listingPhotos.orderIndex));
    expect(rows.map((r) => r.orderIndex)).toEqual([0, 1, 2, 3]);
    expect(rows.map((r) => r.id)).toEqual(ids);
  });

  it("rejects ids that do not belong to the listing with 400", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    const ids = await seedPhotos(listingId, 3);
    // A foreign photo on a second listing owned by the same user.
    const otherListing = await seedListing(userId);
    const [foreign] = await seedPhotos(otherListing, 1);
    mockUserId = userId;

    // Same count (3) as the listing's photos, but one id is foreign.
    const res = await PATCH(
      patchReq([ids[0]!, ids[1]!, foreign!]),
      buildCtx(listingId),
    );
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe("invalid_order");
  });

  it("accepts a full permutation and renumbers contiguously 0..n-1", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    const ids = await seedPhotos(listingId, 4); // 0,1,2,3
    mockUserId = userId;

    // Reverse the order: [3,2,1,0] of original ids.
    const reversed = [...ids].reverse();
    const res = await PATCH(patchReq(reversed), buildCtx(listingId));
    expect(res.status).toBe(200);

    const rows = await db
      .select({ id: listingPhotos.id, orderIndex: listingPhotos.orderIndex })
      .from(listingPhotos)
      .where(eq(listingPhotos.listingId, listingId))
      .orderBy(asc(listingPhotos.orderIndex));
    // Contiguous, no duplicates, and matches the submitted order.
    expect(rows.map((r) => r.orderIndex)).toEqual([0, 1, 2, 3]);
    expect(rows.map((r) => r.id)).toEqual(reversed);
  });

  it("returns 404 for a listing the caller does not own", async () => {
    const a = await seedAgent();
    const b = await seedAgent();
    const listingId = await seedListing(b.userId);
    const ids = await seedPhotos(listingId, 2);
    mockUserId = a.userId; // caller A, listing belongs to B

    const res = await PATCH(patchReq([ids[1]!, ids[0]!]), buildCtx(listingId));
    expect(res.status).toBe(404);
  });

  it("denies live Viewer authority inside the reorder transaction", async () => {
    const owner = await seedAgent();
    const viewer = await seedAgent();
    const [org] = await db
      .insert(organizations)
      .values({
        name: "Reorder Viewer Team",
        slug: `reorder-viewer-${rnd()}`,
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
    const ids = await seedPhotos(listingId, 2);
    mockUserId = viewer.userId;

    const res = await PATCH(patchReq([...ids].reverse()), buildCtx(listingId));

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "viewer_read_only" });
    const rows = await db
      .select({ id: listingPhotos.id })
      .from(listingPhotos)
      .where(eq(listingPhotos.listingId, listingId))
      .orderBy(asc(listingPhotos.orderIndex));
    expect(rows.map((row) => row.id)).toEqual(ids);
  });
});

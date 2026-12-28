import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import {
  agentProfile,
  db,
  listingPhotos,
  listings,
  users,
} from "@reeltor/db";

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

let mockUserId: string;
const testUserIds: string[] = [];
const testListingIds: string[] = [];

vi.mock("@/lib/ensure-user", () => ({
  ensureUser: async () => {
    const [u] = await db.select().from(users).where(eq(users.id, mockUserId));
    if (!u) throw new Error("user not found");
    return u;
  },
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true, retryAfter: 0 }),
}));

vi.mock("@reeltor/storage-notify/r2", () => ({
  getObjectBuffer: vi.fn().mockRejectedValue(new Error("no hero")),
}));

import { getObjectBuffer } from "@reeltor/storage-notify/r2";
import { POST } from "./route";

async function seedListingWithPhoto(opts?: { isSample?: boolean }) {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@flyer.test` })
    .returning();
  if (!u) throw new Error("user seed failed");
  testUserIds.push(u.id);
  mockUserId = u.id;
  await db.insert(agentProfile).values({
    userId: u.id,
    slug: `agent-${rnd()}`,
    displayName: "Flyer Agent",
  });
  const [l] = await db
    .insert(listings)
    .values({
      userId: u.id,
      slug: `listing-${rnd()}`,
      status: "active",
      addressFull: "123 Flyer St",
      isSample: opts?.isSample ?? false,
      priceCents: 250_000_00,
      currency: "USD",
      beds: 2,
      baths: 1,
      m2: 70,
    })
    .returning();
  if (!l) throw new Error("listing seed failed");
  testListingIds.push(l.id);
  await db.insert(listingPhotos).values({
    listingId: l.id,
    r2Key: `uploads/${u.id}/hero.jpg`,
    orderIndex: 0,
  });
  return { listingId: l.id, userId: u.id };
}

async function cleanup() {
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
    await db.delete(users).where(inArray(users.id, testUserIds));
  }
  testListingIds.length = 0;
  testUserIds.length = 0;
}

describe("POST /api/listings/[id]/flyer", () => {
  beforeEach(cleanup);
  afterAll(cleanup);

  it("returns a PNG for an owned listing", async () => {
    const { listingId } = await seedListingWithPhoto();
    const res = await POST(new Request("http://t/", { method: "POST" }), {
      params: Promise.resolve({ id: listingId }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  });

  it("refuses a sample listing", async () => {
    const { listingId } = await seedListingWithPhoto({ isSample: true });
    const res = await POST(new Request("http://t/", { method: "POST" }), {
      params: Promise.resolve({ id: listingId }),
    });
    expect(res.status).toBe(403);
  });

  it("404s a listing outside the workspace", async () => {
    await seedListingWithPhoto();
    const res = await POST(new Request("http://t/", { method: "POST" }), {
      params: Promise.resolve({ id: crypto.randomUUID() }),
    });
    expect(res.status).toBe(404);
  });

  it("leaves out a photo the agent hid", async () => {
    const { listingId } = await seedListingWithPhoto();
    await db
      .update(listingPhotos)
      .set({ isPublic: false })
      .where(eq(listingPhotos.listingId, listingId));
    vi.mocked(getObjectBuffer).mockClear();
    const res = await POST(new Request("http://t/", { method: "POST" }), {
      params: Promise.resolve({ id: listingId }),
    });
    expect(res.status).toBe(200);
    expect(getObjectBuffer).not.toHaveBeenCalled();
  });
});

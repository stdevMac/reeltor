import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import {
  agentProfile,
  conversations,
  createOrganization,
  dataCleanupJobs,
  db,
  issueWorkspaceUploadIntent,
  jobOutbox,
  leads,
  listingPhotos,
  listingImports,
  listings,
  marketingBrandMemory,
  marketingEvents,
  marketingGenerationLocks,
  marketingPosts,
  matchScores,
  messages,
  organizations,
  orgMembers,
  users,
  videos,
  viewings,
  workspaceUploadIntents,
  workspaceMutationFences,
} from "@reeltor/db";

// Server-side HeadObject verification + outbox classify publication for
// POST /api/listings/:id/photos. Client-declared metadata is never trusted.

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

const PHOTO_BARRIER_NAMESPACE = 72_206;
const photoBarrierObjects: Array<{ trigger: string; fn: string }> = [];

async function dropPhotoBarriers(): Promise<void> {
  for (const barrier of photoBarrierObjects.splice(0)) {
    await db.execute(
      sql.raw(`DROP TRIGGER IF EXISTS ${barrier.trigger} ON listing_photos`),
    );
    await db.execute(sql.raw(`DROP FUNCTION IF EXISTS ${barrier.fn}()`));
  }
}

async function waitUntilBlockedBy(blockerPid: number): Promise<number> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const blocked = await db.execute<{ pid: number }>(sql`
      SELECT pid
      FROM pg_stat_activity
      WHERE ${blockerPid} = ANY(pg_blocking_pids(pid))
    `);
    if (blocked[0]) return blocked[0].pid;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for a session blocked by ${blockerPid}`);
}

async function installPhotoInsertBarrier(userId: string) {
  const suffix = rnd()
    .replaceAll(/[^a-z0-9]/g, "")
    .slice(0, 12);
  const fn = `photo_transition_barrier_fn_${suffix}`;
  const trigger = `photo_transition_barrier_${suffix}`;
  photoBarrierObjects.push({ trigger, fn });
  if (!/^[0-9a-f-]{36}$/.test(userId)) throw new Error("unsafe test user id");

  await db.execute(
    sql.raw(`
      CREATE FUNCTION ${fn}() RETURNS trigger AS $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM listings
          WHERE id = NEW.listing_id AND user_id = '${userId}'::uuid
        ) THEN
          PERFORM pg_advisory_xact_lock(
            ${PHOTO_BARRIER_NAMESPACE},
            hashtext('${userId}')
          );
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `),
  );
  await db.execute(
    sql.raw(`
      CREATE TRIGGER ${trigger}
      BEFORE INSERT ON listing_photos
      FOR EACH ROW EXECUTE FUNCTION ${fn}()
    `),
  );

  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let ready!: (pid: number) => void;
  const blockerPid = new Promise<number>((resolve) => {
    ready = resolve;
  });
  const blocker = db.transaction(async (tx) => {
    const [session] = await tx.execute<{ pid: number }>(
      sql`SELECT pg_backend_pid() AS pid`,
    );
    if (!session) throw new Error("failed to identify barrier session");
    await tx.execute(sql`
      SELECT pg_advisory_xact_lock(
        ${PHOTO_BARRIER_NAMESPACE},
        hashtext(${userId})
      )
    `);
    ready(session.pid);
    await released;
  });
  const pid = await blockerPid;
  return {
    waitUntilInsertBlocked: () => waitUntilBlockedBy(pid),
    release,
    done: () => blocker,
  };
}

let mockUserId: string;

const mockPublicDownload = vi.fn(async () => "https://example.test/photo.jpg");
const mockDeleteObject = vi.fn(async () => {});
const headObjectMock = vi.hoisted(() => vi.fn());

vi.mock("@reeltor/storage-notify/r2", () => ({
  publicDownload: (...args: unknown[]) => mockPublicDownload(...(args as [])),
  deleteObject: (...args: unknown[]) => mockDeleteObject(...(args as [])),
  headObject: (...args: unknown[]) => headObjectMock(...(args as [])),
}));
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
    displayName: "Photos Agent",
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

function postReq(body: unknown) {
  return new Request("http://x", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

function okMeta(overrides: Record<string, unknown> = {}) {
  return {
    sizeBytes: 1024,
    contentType: "image/jpeg",
    checksum: `etag-${rnd()}`,
    lastModified: new Date(),
    ...overrides,
  };
}

async function issuePhotoIntent(userId: string, key: string) {
  return issueWorkspaceUploadIntent(userId, {
    purpose: "generic",
    objectKey: key,
    expectedContentType: "image/jpeg",
    expectedBytes: 1024,
    expiresInMs: 600_000,
  });
}

describe("POST /api/listings/:id/photos — server-side verification", () => {
  beforeEach(async () => {
    await dropPhotoBarriers();
    await db.delete(workspaceUploadIntents);
    await db.delete(workspaceMutationFences);
    await db.delete(dataCleanupJobs);
    await db.delete(jobOutbox);
    await db.delete(matchScores);
    await db.delete(viewings);
    await db.delete(marketingEvents);
    await db.delete(marketingPosts);
    await db.delete(marketingBrandMemory);
    await db.delete(marketingGenerationLocks);
    await db.delete(listingImports);
    await db.delete(videos);
    await db.delete(leads);
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(listingPhotos);
    await db.delete(listings);
    await db.delete(agentProfile);
    await db.update(users).set({ activeOrgId: null });
    // Delete the parent first: the Team-assignment fence intentionally rejects
    // direct membership removal while another test's assigned work remains,
    // whereas the FK cascade from organization deletion is the supported full
    // workspace teardown and clears membership safely.
    await db.delete(organizations);
    await db.delete(orgMembers);
    await db.delete(users);
    mockPublicDownload.mockClear();
    mockDeleteObject.mockClear();
    headObjectMock.mockReset();
    headObjectMock.mockResolvedValue(okMeta());
  });

  afterEach(async () => {
    await dropPhotoBarriers();
    await db.delete(workspaceUploadIntents);
    await db.delete(dataCleanupJobs);
  });

  it("rejects a key in ANOTHER tenant namespace with 400 invalid_key (no insert)", async () => {
    const a = await seedAgent();
    const b = await seedAgent();
    const listingId = await seedListing(a.userId);
    mockUserId = a.userId;

    const res = await POST(
      postReq({ r2Key: `uploads/${b.userId}/abcd-photo.jpg` }),
      buildCtx(listingId),
    );
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe("invalid_key");
    expect(headObjectMock).not.toHaveBeenCalled();

    const rows = await db
      .select()
      .from(listingPhotos)
      .where(eq(listingPhotos.listingId, listingId));
    expect(rows).toHaveLength(0);
  });

  it("rejects a traversal key even with the right prefix", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    mockUserId = userId;
    const res = await POST(
      postReq({ r2Key: `uploads/${userId}/../../videos/x.mp4` }),
      buildCtx(listingId),
    );
    expect(res.status).toBe(400);
    const rows = await db
      .select()
      .from(listingPhotos)
      .where(eq(listingPhotos.listingId, listingId));
    expect(rows).toHaveLength(0);
  });

  it("rejects when the object is missing in R2", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    mockUserId = userId;
    headObjectMock.mockResolvedValueOnce(null);
    const key = `uploads/${userId}/missing-photo.jpg`;
    const res = await POST(postReq({ r2Key: key }), buildCtx(listingId));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "upload_not_found" });
    expect(mockDeleteObject).toHaveBeenCalledWith(key);
  });

  it("rejects an over-cap object and cleans up the orphan", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    mockUserId = userId;
    const key = `uploads/${userId}/huge-photo.jpg`;
    headObjectMock.mockResolvedValueOnce(
      okMeta({ sizeBytes: 50 * 1024 * 1024 }),
    );

    const res = await POST(postReq({ r2Key: key }), buildCtx(listingId));

    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({
      error: "file_too_large",
    });
    expect(mockDeleteObject).toHaveBeenCalledWith(key);
    const rows = await db
      .select()
      .from(listingPhotos)
      .where(eq(listingPhotos.listingId, listingId));
    expect(rows).toHaveLength(0);
  });

  it("rejects disallowed MIME and MIME/extension mismatch", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    mockUserId = userId;

    headObjectMock.mockResolvedValueOnce(okMeta({ contentType: "text/html" }));
    let res = await POST(
      postReq({ r2Key: `uploads/${userId}/x.jpg` }),
      buildCtx(listingId),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_content_type" });

    headObjectMock.mockResolvedValueOnce(okMeta({ contentType: "image/png" }));
    res = await POST(
      postReq({ r2Key: `uploads/${userId}/x.jpg` }),
      buildCtx(listingId),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: "mime_extension_mismatch",
    });
  });

  it("rejects when the listing photo cap is reached", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    mockUserId = userId;
    // Seed 30 photos (the cap).
    for (let i = 0; i < 30; i++) {
      await db.insert(listingPhotos).values({
        listingId,
        r2Key: `uploads/${userId}/seed-${i}.jpg`,
        orderIndex: i,
      });
    }
    const res = await POST(
      postReq({ r2Key: `uploads/${userId}/one-more.jpg` }),
      buildCtx(listingId),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "photo_cap_exceeded" });
  });

  it("rejects a duplicate key already attached", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    mockUserId = userId;
    const key = `uploads/${userId}/dup.jpg`;
    await db.insert(listingPhotos).values({
      listingId,
      r2Key: key,
      orderIndex: 0,
    });
    const res = await POST(postReq({ r2Key: key }), buildCtx(listingId));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "duplicate_key" });
    // Duplicate keys are still referenced — do not delete the live object.
    expect(mockDeleteObject).not.toHaveBeenCalled();
  });

  it("accepts a valid image, returns 201, and publishes classify via outbox", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    mockUserId = userId;
    const key = `uploads/${userId}/abcd-photo.jpg`;
    const intent = await issuePhotoIntent(userId, key);
    const res = await POST(
      postReq({ r2Key: key, intentToken: intent.intentToken }),
      buildCtx(listingId),
    );
    expect(res.status).toBe(201);
    const json = (await res.json()) as { photo: { id: string; r2Key: string } };
    expect(json.photo?.r2Key).toBe(key);

    const rows = await db
      .select()
      .from(listingPhotos)
      .where(eq(listingPhotos.listingId, listingId));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.r2Key).toBe(key);

    const events = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.dedupeKey, `classify-photo_${json.photo.id}`));
    expect(events).toHaveLength(1);
    expect(events[0]?.topic).toBe("classify-photo");
    expect(events[0]?.status).toBe("pending");
    expect(events[0]?.payload).toMatchObject({
      photoId: json.photo.id,
      userId,
      orgId: null,
      listingId,
      classificationGeneration: 1,
    });
    expect(
      (
        await db
          .select()
          .from(workspaceUploadIntents)
          .where(eq(workspaceUploadIntents.id, intent.id))
      )[0]?.status,
    ).toBe("consumed");
    expect(
      await db
        .select()
        .from(dataCleanupJobs)
        .where(eq(dataCleanupJobs.id, intent.id)),
    ).toEqual([]);
  });

  it("rejects a valid uploaded object when its one-time intent is missing", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    mockUserId = userId;
    const key = `uploads/${userId}/no-intent.jpg`;

    const res = await POST(postReq({ r2Key: key }), buildCtx(listingId));

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "upload_intent_required" });
    expect(
      await db
        .select()
        .from(listingPhotos)
        .where(eq(listingPhotos.listingId, listingId)),
    ).toEqual([]);
  });

  it("cannot publish a stale Personal classify job after Team creation wins the attach race", async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    mockUserId = userId;
    const key = `uploads/${userId}/transition-photo.jpg`;
    const intent = await issuePhotoIntent(userId, key);
    const barrier = await installPhotoInsertBarrier(userId);

    const responsePromise = POST(
      postReq({ r2Key: key, intentToken: intent.intentToken }),
      buildCtx(listingId),
    );
    const photoInsertPid = await barrier.waitUntilInsertBlocked();

    let organizationSettled = false;
    const organizationPromise = createOrganization({
      ownerUserId: userId,
      name: `Photo Transition Team ${rnd()}`,
    }).then((created) => {
      organizationSettled = true;
      return created;
    });

    const deadline = Date.now() + 5_000;
    while (!organizationSettled && Date.now() < deadline) {
      const blocked = await db.execute<{ pid: number }>(sql`
        SELECT pid
        FROM pg_stat_activity
        WHERE ${photoInsertPid} = ANY(pg_blocking_pids(pid))
      `);
      if (blocked.length > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    barrier.release();
    await barrier.done();
    const [response, created] = await Promise.all([
      responsePromise,
      organizationPromise,
    ]);
    expect(response.status).toBe(201);
    const body = (await response.json()) as { photo: { id: string } };
    const [event] = await db
      .select({ payload: jobOutbox.payload })
      .from(jobOutbox)
      .where(eq(jobOutbox.dedupeKey, `classify-photo_${body.photo.id}`));

    expect(event?.payload).toMatchObject({
      photoId: body.photo.id,
      userId,
      orgId: created.org.id,
      listingId,
      classificationGeneration: 1,
    });
  });

  it("denies live Viewer authority inside the attach transaction", async () => {
    const owner = await seedAgent();
    const viewer = await seedAgent();
    const listingId = await seedListing(viewer.userId);
    const key = `uploads/${viewer.userId}/viewer-denied.jpg`;
    const intent = await issuePhotoIntent(viewer.userId, key);
    const [org] = await db
      .insert(organizations)
      .values({
        name: "Attach Viewer Team",
        slug: `attach-viewer-${rnd()}`,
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
    headObjectMock.mockImplementationOnce(async () => {
      // The request passed its Personal preflight. Move the listing to a
      // valid manager assignment before demoting the actor, then prove the
      // transaction observes the live Viewer role under the transition lock.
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
      return okMeta();
    });
    mockUserId = viewer.userId;

    const res = await POST(
      postReq({ r2Key: key, intentToken: intent.intentToken }),
      buildCtx(listingId),
    );

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "viewer_read_only" });
    expect(
      await db
        .select()
        .from(listingPhotos)
        .where(eq(listingPhotos.listingId, listingId)),
    ).toEqual([]);
    expect(await db.select().from(jobOutbox)).toEqual([]);
    expect(
      (
        await db
          .select()
          .from(workspaceUploadIntents)
          .where(eq(workspaceUploadIntents.id, intent.id))
      )[0]?.status,
    ).toBe("issued");
  });
});

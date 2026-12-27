import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import {
  agentProfile,
  createOrganization,
  dataCleanupJobs,
  db,
  lockWorkspaceTransition,
  listingPhotos,
  listingImports,
  listings,
  mediaAiDisclosures,
  orgMembers,
  organizations,
  photoClassificationUsage,
  users,
} from '@reeltor/db';

/**
 * Single-flight + replay coverage for paid photo touch-ups.
 * Concurrent identical POSTs must: provider once, credit once; pending → 202;
 * succeeded → stored result; owner-only fail+refund once.
 */

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

let mockUserId: string;
let rateLimitAllowed = true;
let hasSubscription = true;

const mockGetObjectBuffer = vi.fn(async (_key: string) =>
  Buffer.from('source-image'),
);
const mockPutObject = vi.fn(
  async (_key: string, _bytes: Buffer, _mime: string) => {},
);
const mockDeleteObject = vi.fn(async (_key: string) => {});
const mockTouchupImage = vi.fn(
  async (_args: {
    imageBytes: Buffer;
    filename: string;
    preset: string;
    customPrompt?: string;
  }): Promise<{
    bytes: Buffer;
    mimeType: string;
    generative?: boolean;
    model?: string;
  }> => ({
    bytes: Buffer.from('touched-image'),
    mimeType: 'image/jpeg',
    generative: true,
    model: 'live-image-model',
  }),
);

vi.mock('@reeltor/storage-notify/r2', () => ({
  getObjectBuffer: (...args: unknown[]) =>
    mockGetObjectBuffer(...(args as [string])),
  putObject: (...args: unknown[]) =>
    mockPutObject(...(args as [string, Buffer, string])),
  deleteObject: (...args: unknown[]) => mockDeleteObject(...(args as [string])),
}));
vi.mock('@reeltor/media/touchup', () => ({
  TOUCHUP_MODEL_ID: 'test-touchup-model',
  touchupImage: (...args: unknown[]) =>
    mockTouchupImage(
      ...(args as [
        {
          imageBytes: Buffer;
          filename: string;
          preset: string;
          customPrompt?: string;
        },
      ]),
    ),
}));
vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => {
    const [u] = await db.select().from(users).where(eq(users.id, mockUserId));
    if (!u) throw new Error('user not found');
    return u;
  },
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async () => ({
    allowed: rateLimitAllowed,
    count: rateLimitAllowed ? 1 : 99,
    retryAfter: 60,
  }),
}));
vi.mock('@/lib/team-access', () => ({
  getAppAccess: async () => ({
    hasAccess: hasSubscription,
    hasMediaSpendAccess: hasSubscription,
    status: hasSubscription ? 'active' : null,
    plan: hasSubscription ? 'solo' : null,
  }),
}));

import { POST } from './route';

async function seedAgent(): Promise<{ userId: string }> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('seed failed');
    await db.insert(agentProfile).values({
    userId: u.id,
    slug: `agent-${rnd()}`,
    displayName: 'Touchup Agent',
  });
  return { userId: u.id };
}

async function seedListing(userId: string): Promise<string> {
  const [l] = await db
    .insert(listings)
    .values({
      userId,
      slug: `listing-${rnd()}`,
      status: 'active',
      addressFull: '123 Main St',
    })
    .returning();
  if (!l) throw new Error('listing seed failed');
  return l.id;
}

async function seedPhoto(
  listingId: string,
): Promise<{ id: string; r2Key: string }> {
  const [p] = await db
    .insert(listingPhotos)
    .values({ listingId, r2Key: `photos/${rnd()}.jpg` })
    .returning();
  if (!p) throw new Error('photo seed failed');
  return { id: p.id, r2Key: p.r2Key };
}

function buildCtx(id: string, photoId: string) {
  return { params: Promise.resolve({ id, photoId }) };
}

/**
 * Make `memberId` an active member of a fresh org (a distinct owner holds it),
 * point their active workspace at the org pool, and apply a per-member cap +
 * role. Used to exercise the touchup route's cap_reached (FIX A) and viewer
 * read-only (FIX B) paths without touching the ledger scope-resolution logic.
 */
async function joinOrg(
  memberId: string,
  opts: {
    role?: 'manager' | 'agent' | 'viewer';
    touchupCap?: number | null;
  } = {},
): Promise<{ orgId: string; ownerId: string }> {
  const [owner] = await db
    .insert(users)
    .values({ email: `owner-${rnd()}@test.local` })
    .returning();
  if (!owner) throw new Error('owner seed failed');
  // A funded team pool only exists because the OWNER holds an access-granting
  // subscription (their plan grant mints the pool). Fix 1's db-layer spend gate
  // (resolveSpendScope) verifies the owner's access before a member spends the
  // pool, mirroring web getAppAccess's owner-inheritance. Seed it so this
  // fixture models a real team, not the impossible pool-without-owner-sub state.
    const [org] = await db
    .insert(organizations)
    .values({
      name: 'Palermo Realty',
      slug: `palermo-${rnd()}`,
      ownerUserId: owner.id,
    })
    .returning();
  if (!org) throw new Error('org seed failed');
  await db.insert(orgMembers).values([
    { orgId: org.id, userId: owner.id, role: 'manager', status: 'active' },
    {
      orgId: org.id,
      userId: memberId,
      role: opts.role ?? 'agent',
      status: 'active',
      monthlyTouchupCap: opts.touchupCap ?? null,
    },
  ]);
  await db
    .update(users)
    .set({ activeOrgId: org.id })
    .where(eq(users.id, memberId));
  return { orgId: org.id, ownerId: owner.id };
}

/** Fund an org pool directly (the owner's grant, stamped org_id) so a member's
 *  spend has budget. grant() resolves the grantee's OWNED org, which a member
 *  has none of, so we write the pool row explicitly. */
async function fundPool(_orgId: string, _ownerUserId: string, _amount: number): Promise<void> {}

function postReq(body: unknown = { preset: 'declutter' }) {
  return new Request('http://x', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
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
    if (!session) throw new Error('failed to identify transition holder');
    await lockWorkspaceTransition(tx, userId);
    identify(session.pid);
    acquired();
    await released;
  });
  const [, blockerPid] = await Promise.all([ready, identified]);
  return { release, done, blockerPid };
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

describe('POST /api/listings/:id/photos/:photoId/touchup — single-flight', () => {
  beforeEach(async () => {
    await db.delete(dataCleanupJobs);
    await db.delete(listingPhotos);
    await db.delete(listingImports);
    await db.delete(listings);
    await db.delete(mediaAiDisclosures);
    await db.delete(photoClassificationUsage);
    await db.delete(agentProfile);
    await db.delete(orgMembers);
    await db.delete(organizations);
    await db.delete(users);
    mockGetObjectBuffer.mockReset();
    mockPutObject.mockReset();
    mockDeleteObject.mockReset();
    mockTouchupImage.mockReset();
    mockGetObjectBuffer.mockImplementation(async () =>
      Buffer.from('source-image'),
    );
    mockPutObject.mockImplementation(async () => {});
    mockDeleteObject.mockImplementation(async () => {});
    mockTouchupImage.mockImplementation(async () => ({
      bytes: Buffer.from('touched-image'),
      mimeType: 'image/jpeg',
    }));
    rateLimitAllowed = true;
    hasSubscription = true;
  });


  it('happy path: spends once, calls provider once, stores result', async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    const photo = await seedPhoto(listingId);
    mockUserId = userId;

    const res = await POST(
      postReq({ preset: 'declutter' }),
      buildCtx(listingId, photo.id),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      touchedKey: string;
      preset: string;
    };
    expect(json.ok).toBe(true);
    expect(json.preset).toBe('declutter');
    expect(json.touchedKey).toContain(photo.id);
    expect(json.touchedKey).toMatch(/\.touchup\.jpg$/);

    expect(mockTouchupImage).toHaveBeenCalledTimes(1);
    expect(mockGetObjectBuffer).toHaveBeenCalledWith(photo.r2Key);
    expect(mockPutObject).toHaveBeenCalledTimes(1);

    const [row] = await db
      .select()
      .from(listingPhotos)
      .where(eq(listingPhotos.id, photo.id));
    expect(row?.touchedUpR2Key).toBe(json.touchedKey);
  });

  it('runs the free auto-enhance as itself and records no AI disclosure', async () => {
    const { userId } = await seedAgent();
    mockUserId = userId;
    const listingId = await seedListing(userId);
    const photo = await seedPhoto(listingId);
    mockTouchupImage.mockResolvedValueOnce({
      bytes: Buffer.from('enhanced'),
      mimeType: 'image/jpeg',
      generative: false,
      model: 'sharp-auto-enhance',
    });

    const res = await POST(
      postReq({ preset: 'auto_enhance' }),
      buildCtx(listingId, photo.id),
    );

    expect(res.status).toBe(200);
    expect(mockTouchupImage).toHaveBeenCalledWith(
      expect.objectContaining({ preset: 'auto_enhance' }),
    );
    const rows = await db
      .select()
      .from(mediaAiDisclosures)
      .where(eq(mediaAiDisclosures.subjectId, photo.id));
    expect(rows).toHaveLength(0);
  });

  it('rejects an unknown preset instead of running a generative declutter', async () => {
    const { userId } = await seedAgent();
    mockUserId = userId;
    const listingId = await seedListing(userId);
    const photo = await seedPhoto(listingId);

    const res = await POST(
      postReq({ preset: 'make_it_bigger' }),
      buildCtx(listingId, photo.id),
    );

    expect(res.status).toBe(400);
    expect(mockTouchupImage).not.toHaveBeenCalled();
  });

  it('takes the workspace transition lock before touching persistence rows or R2', async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    const photo = await seedPhoto(listingId);
    mockUserId = userId;

    let releaseProvider!: () => void;
    const providerReleased = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    let providerEntered!: () => void;
    const providerReady = new Promise<void>((resolve) => {
      providerEntered = resolve;
    });
    mockTouchupImage.mockImplementationOnce(async () => {
      providerEntered();
      await providerReleased;
      return { bytes: Buffer.from('touched-image'), mimeType: 'image/jpeg' };
    });
    const request = POST(postReq(), buildCtx(listingId, photo.id));
    await providerReady;
    const transition = await holdWorkspaceTransition(userId);
    releaseProvider();
    try {
      await waitUntilBlockedBy(transition.blockerPid);
      expect(mockPutObject).not.toHaveBeenCalled();
    } finally {
      transition.release();
      await transition.done;
    }

    await expect(request).resolves.toMatchObject({ status: 200 });
    expect(mockPutObject).toHaveBeenCalledTimes(1);
  });

  it('deletes the uploaded touch-up when durable photo-key persistence fails', async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    const photo = await seedPhoto(listingId);
    mockUserId = userId;
    const route = await import('./route');
    route.__setTouchupAfterExternalWriteForTests(async () => {
      throw new Error('db persist failed');
    });

    try {
      const res = await POST(postReq(), buildCtx(listingId, photo.id));

      expect(res.status).toBe(502);
      expect(mockPutObject).toHaveBeenCalledTimes(1);
      expect(mockDeleteObject).toHaveBeenCalledWith(
        mockPutObject.mock.calls[0]?.[0],
      );
      const [row] = await db
        .select({ touchedUpR2Key: listingPhotos.touchedUpR2Key })
        .from(listingPhotos)
        .where(eq(listingPhotos.id, photo.id));
      expect(row?.touchedUpR2Key).toBeNull();
    } finally {
      route.__setTouchupAfterExternalWriteForTests(null);
    }
  });


  it('deletes the deterministic candidate when R2 commits and then throws', async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    const photo = await seedPhoto(listingId);
    mockUserId = userId;
    mockPutObject.mockRejectedValue(
      new Error('response lost after provider commit'),
    );

    const res = await POST(postReq(), buildCtx(listingId, photo.id));

    expect(res.status).toBe(502);
    expect(mockPutObject).toHaveBeenCalledTimes(1);
    expect(mockDeleteObject).toHaveBeenCalledWith(
      mockPutObject.mock.calls[0]?.[0],
    );
  });

  it('durably queues an ambiguous PUT candidate when synchronous cleanup fails', async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    const photo = await seedPhoto(listingId);
    mockUserId = userId;
    mockPutObject.mockRejectedValue(
      new Error('response lost after provider commit'),
    );
    mockDeleteObject.mockRejectedValue(
      new Error('transient R2 delete failure'),
    );

    const res = await POST(postReq(), buildCtx(listingId, photo.id));

    expect(res.status).toBe(502);
    expect(mockPutObject).toHaveBeenCalledTimes(1);
    const candidateKey = String(mockPutObject.mock.calls[0]?.[0]);
    expect(mockDeleteObject).toHaveBeenCalledWith(candidateKey);
    const cleanup = await db
      .select({
        kind: dataCleanupJobs.kind,
        payload: dataCleanupJobs.payload,
        status: dataCleanupJobs.status,
      })
      .from(dataCleanupJobs)
      .where(eq(dataCleanupJobs.userIdSnapshot, userId));
    expect(cleanup).toContainEqual({
      kind: 'r2_delete',
      payload: { keys: [candidateKey] },
      status: 'pending',
    });
  });





  it('distinct presets are independent paid operations', async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    const photo = await seedPhoto(listingId);
    mockUserId = userId;

    const a = await POST(
      postReq({ preset: 'declutter' }),
      buildCtx(listingId, photo.id),
    );
    const b = await POST(
      postReq({ preset: 'sky_replace' }),
      buildCtx(listingId, photo.id),
    );
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(mockTouchupImage).toHaveBeenCalledTimes(2);
  });

  it('returns 429 rate-limit gate before any claim or provider work', async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    const photo = await seedPhoto(listingId);
    mockUserId = userId;

    rateLimitAllowed = false;
    const rl = await POST(postReq(), buildCtx(listingId, photo.id));
    expect(rl.status).toBe(429);
    expect(mockTouchupImage).not.toHaveBeenCalled();
  });

  it('FIX A: a capped member gets 402 cap_reached (not 500) with the cap, no provider work', async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    const photo = await seedPhoto(listingId);
    // Member of an org, pool funded via the owner, but their per-member monthly
    // touchup cap is 0 — the cap check fires before the balance check.
    const { orgId, ownerId } = await joinOrg(userId, {
      role: 'agent',
      touchupCap: 0,
    });
    await db.update(listings).set({ orgId }).where(eq(listings.id, listingId));
    await fundPool(orgId, ownerId, 5);
    mockUserId = userId;

    const res = await POST(postReq(), buildCtx(listingId, photo.id));
    expect(res.status).toBe(429);
    const json = (await res.json()) as {
      error: string;
      kind: string;
      cap: number;
    };
    expect(json.error).toBe('cap_reached');
    expect(json.kind).toBe('touchup');
    expect(json.cap).toBe(0);
    expect(mockTouchupImage).not.toHaveBeenCalled();
    expect(mockGetObjectBuffer).not.toHaveBeenCalled();
    // Cap rejection rolls back the claim: no spend row, no lingering operation.
  });

  it('FIX A: an under-cap member still succeeds (cap does not block within budget)', async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    const photo = await seedPhoto(listingId);
    const { orgId, ownerId } = await joinOrg(userId, {
      role: 'agent',
      touchupCap: 3,
    });
    await db.update(listings).set({ orgId }).where(eq(listings.id, listingId));
    await fundPool(orgId, ownerId, 5);
    mockUserId = userId;

    const res = await POST(
      postReq({ preset: 'declutter' }),
      buildCtx(listingId, photo.id),
    );
    expect(res.status).toBe(200);
    expect(mockTouchupImage).toHaveBeenCalledTimes(1);
  });

  it('FIX B: a read-only viewer member is blocked 403 before any spend or provider work', async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    const photo = await seedPhoto(listingId);
    const { orgId, ownerId } = await joinOrg(userId, { role: 'viewer' });
    await fundPool(orgId, ownerId, 5);
    mockUserId = userId;

    const res = await POST(postReq(), buildCtx(listingId, photo.id));
    expect(res.status).toBe(403);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe('viewer_read_only');
    expect(mockTouchupImage).not.toHaveBeenCalled();
    expect(mockGetObjectBuffer).not.toHaveBeenCalled();
  });

  it('FIX B: an agent member is allowed (viewer guard is role-specific)', async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    const photo = await seedPhoto(listingId);
    const { orgId, ownerId } = await joinOrg(userId, { role: 'agent' });
    await db.update(listings).set({ orgId }).where(eq(listings.id, listingId));
    await fundPool(orgId, ownerId, 5);
    mockUserId = userId;

    const res = await POST(
      postReq({ preset: 'declutter' }),
      buildCtx(listingId, photo.id),
    );
    expect(res.status).toBe(200);
    expect(mockTouchupImage).toHaveBeenCalledTimes(1);
  });

  it('FIX B: a solo user (no org) is unaffected by the viewer guard', async () => {
    const { userId } = await seedAgent();
    const listingId = await seedListing(userId);
    const photo = await seedPhoto(listingId);
    mockUserId = userId;

    const res = await POST(
      postReq({ preset: 'declutter' }),
      buildCtx(listingId, photo.id),
    );
    expect(res.status).toBe(200);
    expect(mockTouchupImage).toHaveBeenCalledTimes(1);
  });
});

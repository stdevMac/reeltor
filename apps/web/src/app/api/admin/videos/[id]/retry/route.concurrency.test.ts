import { beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import {
  adminAuditLog,
  db,
  jobOutbox,
  listings,
  lockWorkspaceTransition,
  users,
  videos,
} from '@reeltor/db';

const state = vi.hoisted(() => ({
  actor: { id: '', email: 'retry-admin@test.local' },
}));

vi.mock('@/lib/admin', () => ({
  adminGuard: vi.fn(async () => ({ actor: state.actor })),
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({
    allowed: true,
    count: 1,
    retryAfter: 0,
  })),
}));
vi.mock('@/lib/queue', () => ({
  enqueueVideo: vi.fn(async () => {}),
  removeVideoJob: vi.fn(async () => {}),
}));

import { POST } from './route';

function callRetry(id: string): Promise<Response> {
  return POST(new Request('http://localhost/retry', { method: 'POST' }), {
    params: Promise.resolve({ id }),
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

describe('POST /api/admin/videos/:id/retry concurrency', () => {
  beforeEach(async () => {
    await db.delete(adminAuditLog);
    await db.delete(jobOutbox);
    await db.delete(videos);
    await db.delete(users);
  });

  it('atomically claims one failed retry and commits one durable enqueue intent', async () => {
    const [admin, agent] = await db
      .insert(users)
      .values([
        { email: `admin-${Date.now()}@test.local` },
        { email: `agent-${Date.now()}@test.local` },
      ])
      .returning();
    if (!admin || !agent) throw new Error('user seed failed');
    state.actor = { id: admin.id, email: admin.email };
    const [video] = await db
      .insert(videos)
      .values({
        userId: agent.id,
        status: 'failed',
        inputType: 'upload',
        sourcePhotos: [],
      })
      .returning();
    if (!video) throw new Error('video seed failed');

    const responses = await Promise.all([
      callRetry(video.id),
      callRetry(video.id),
    ]);

    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    const intents = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.topic, 'process-video'));
    expect(intents).toHaveLength(1);
    const [retriedVideo] = await db
      .select({ attemptToken: videos.attemptToken })
      .from(videos)
      .where(eq(videos.id, video.id));
    expect(intents[0]).toMatchObject({
      status: 'pending',
      payload: {
        videoId: video.id,
        attemptToken: retriedVideo?.attemptToken,
      },
    });
  });

  it('refuses while another video of the same listing is on its way', async () => {
    const [admin] = await db
      .insert(users)
      .values({ email: `admin-busy-${Date.now()}@test.local` })
      .returning();
    state.actor = { id: admin!.id, email: admin!.email };
    const [listing] = await db
      .insert(listings)
      .values({ userId: admin!.id, slug: `busy-${Date.now()}`, addressFull: 'Honduras 4800' })
      .returning();
    const base = { userId: admin!.id, listingId: listing!.id, inputType: 'upload' as const };
    const [failed, running] = await db
      .insert(videos)
      .values([
        { ...base, status: 'failed' },
        { ...base, status: 'processing' },
      ])
      .returning();

    const refused = await callRetry(failed!.id);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: 'video_in_progress' });
    expect(await db.select().from(jobOutbox)).toEqual([]);

    await db.update(videos).set({ status: 'ready' }).where(eq(videos.id, running!.id));
    expect((await callRetry(failed!.id)).status).toBe(200);
  });

  it('waits on the workspace transition lock before claiming the failed video row', async () => {
    const [admin, agent] = await db
      .insert(users)
      .values([
        { email: `admin-order-${Date.now()}@test.local` },
        { email: `agent-order-${Date.now()}@test.local` },
      ])
      .returning();
    if (!admin || !agent) throw new Error('user seed failed');
    state.actor = { id: admin.id, email: admin.email };
    const [video] = await db
      .insert(videos)
      .values({
        userId: agent.id,
        status: 'failed',
        inputType: 'upload',
        sourcePhotos: [],
      })
      .returning();
    if (!video) throw new Error('video seed failed');

    const transition = await holdWorkspaceTransition(agent.id);
    const retry = callRetry(video.id);
    try {
      await waitUntilBlockedBy(transition.blockerPid);

      const [whileBlocked] = await db
        .select({ status: videos.status })
        .from(videos)
        .where(eq(videos.id, video.id));
      expect(whileBlocked?.status).toBe('failed');

      // The transition lock must be the first lock in the retry transaction.
      // If retry already owns videos(id) and only then waits on transition,
      // this independent FOR UPDATE blocks and exposes the inversion.
      await db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout = '200ms'`);
        await tx
          .select({ id: videos.id })
          .from(videos)
          .where(eq(videos.id, video.id))
          .for('update');
      });
    } finally {
      transition.release();
      await transition.done;
    }

    await expect(retry).resolves.toMatchObject({ status: 200 });
  });

  it('retries under the authoritative assignee after reassignment wins the first observation', async () => {
    const [admin, oldAssignee, newAssignee] = await db
      .insert(users)
      .values([
        { email: `admin-reassign-${Date.now()}@test.local` },
        { email: `old-reassign-${Date.now()}@test.local` },
        { email: `new-reassign-${Date.now()}@test.local` },
      ])
      .returning();
    if (!admin || !oldAssignee || !newAssignee) {
      throw new Error('user seed failed');
    }
    state.actor = { id: admin.id, email: admin.email };
    const [video] = await db
      .insert(videos)
      .values({
        userId: oldAssignee.id,
        status: 'failed',
        inputType: 'upload',
        sourcePhotos: [],
      })
      .returning();
    if (!video) throw new Error('video seed failed');

    const transition = await holdWorkspaceTransition(oldAssignee.id);
    const retry = callRetry(video.id);
    try {
      await waitUntilBlockedBy(transition.blockerPid);
      await db
        .update(videos)
        .set({ userId: newAssignee.id })
        .where(eq(videos.id, video.id));
    } finally {
      transition.release();
      await transition.done;
    }

    await expect(retry).resolves.toMatchObject({ status: 200 });
  });
});

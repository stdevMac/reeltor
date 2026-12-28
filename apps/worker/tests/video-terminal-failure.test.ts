/**
 * Video terminal failure handling: delivery-aware, attempt-aware, and
 * emails the agent on stall/terminal failures.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

type DbModule = typeof import('@reeltor/db');
type HandlerModule = typeof import('../src/video-terminal-failure.js');
type SettlementModule = typeof import('../src/video-terminal-settlement.js');

let dbm: DbModule;
let handleVideoTerminalFailure: HandlerModule['handleVideoTerminalFailure'];
let createVideoTerminalSettlementProcessor: SettlementModule['createVideoTerminalSettlementProcessor'];

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

beforeAll(async () => {
  const g = globalThis as {
    __reeltorDb__?: unknown;
    __reeltorPgClient__?: { end?: () => Promise<void> };
  };
  await g.__reeltorPgClient__?.end?.().catch(() => {});
  g.__reeltorDb__ = undefined;
  g.__reeltorPgClient__ = undefined;
  vi.resetModules();
  dbm = await import('@reeltor/db');
  ({ handleVideoTerminalFailure } =
    await import('../src/video-terminal-failure.js'));
  ({ createVideoTerminalSettlementProcessor } =
    await import('../src/video-terminal-settlement.js'));
});

async function seedUser(): Promise<string> {
  const [u] = await dbm.db
    .insert(dbm.users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('seed user failed');
  return u.id;
}

async function seedVideo(
  userId: string,
  status: 'ready' | 'processing' | 'queued' | 'failed',
): Promise<string> {
  const [v] = await dbm.db
    .insert(dbm.videos)
    .values({
      userId,
      status,
      inputType: 'upload',
      sourcePhotos: [],
      listingMeta: { address: 'Av. Test 123' },
      vibe: 'cinematic',
    })
    .returning();
  if (!v) throw new Error('seed video failed');
  return v.id;
}

async function failureInput(videoId: string, error: Error) {
  const [video] = await dbm.db
    .select({ attemptToken: dbm.videos.attemptToken })
    .from(dbm.videos)
    .where(eq(dbm.videos.id, videoId));
  if (!video) throw new Error('video missing');
  return { videoId, attemptToken: video.attemptToken, error };
}

describe('handleVideoTerminalFailure', () => {
  beforeEach(async () => {
    await dbm.db.delete(dbm.videos);
    await dbm.db.delete(dbm.listingImports);
    // Other suites share this database; their leftover assigned Team work would
    // make the membership trigger reject the cleanup below.
    await dbm.db.delete(dbm.viewings);
    await dbm.db.delete(dbm.leads);
    await dbm.db.delete(dbm.conversations);
    await dbm.db.delete(dbm.listings);
    await dbm.db.delete(dbm.orgMembers);
    await dbm.db.delete(dbm.organizations);
    await dbm.db.delete(dbm.users);
  });

  it('does NOT mark failed or notify when videos.status is ready (delivery-aware)', async () => {
    const userId = await seedUser();
    const videoId = await seedVideo(userId, 'ready');
    const notify = vi.fn();

    await handleVideoTerminalFailure(
      await failureInput(
        videoId,
        Object.assign(new Error('job stalled more than allowable limit'), {
          name: 'UnrecoverableError',
        }),
      ),
      { notifyVideoFailed: notify },
    );

    expect(notify).not.toHaveBeenCalled();
    const [v] = await dbm.db
      .select()
      .from(dbm.videos)
      .where(eq(dbm.videos.id, videoId));
    expect(v?.status).toBe('ready');
  });

  it('gives a failed video back to the monthly cap, once', async () => {
    const ownerId = await seedUser();
    const { org } = await dbm.createOrganization({ ownerUserId: ownerId, name: `T ${rnd()}` });
    const usage = { userId: ownerId, orgId: org.id, kind: 'video' as const };
    await dbm.countMemberUsage(usage);
    await dbm.countMemberUsage(usage);
    const videoId = await seedVideo(ownerId, 'processing');
    await dbm.db.update(dbm.videos).set({ orgId: org.id }).where(eq(dbm.videos.id, videoId));
    const failure = await failureInput(videoId, new Error('render failed'));
    const deps = { notifyVideoFailed: vi.fn() };
    await handleVideoTerminalFailure(failure, deps);
    await handleVideoTerminalFailure(failure, deps);
    const [row] = await dbm.db
      .select({ count: dbm.usageCounters.count })
      .from(dbm.usageCounters)
      .where(eq(dbm.usageCounters.orgId, org.id));
    expect(row!.count).toBe(1);
  });

  it('marks processing → failed and notifies once on stall path', async () => {
    const userId = await seedUser();
    const videoId = await seedVideo(userId, 'processing');
    const notify = vi.fn().mockResolvedValue({ sent: true });

    await handleVideoTerminalFailure(
      await failureInput(
        videoId,
        Object.assign(new Error('job stalled more than allowable limit'), {
          name: 'UnrecoverableError',
        }),
      ),
      { notifyVideoFailed: notify },
    );

    const [v] = await dbm.db
      .select()
      .from(dbm.videos)
      .where(eq(dbm.videos.id, videoId));
    expect(v?.status).toBe('failed');
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        videoId,
        address: 'Av. Test 123',
      }),
    );
  });

  it('a durable settlement processor settles idempotently on duplicate delivery', async () => {
    const userId = await seedUser();
    const videoId = await seedVideo(userId, 'processing');
    const notify = vi.fn().mockResolvedValue({ sent: true });
    const processor = createVideoTerminalSettlementProcessor((input) =>
      handleVideoTerminalFailure(input, {
        notifyVideoFailed: notify,
      }),
    );
    const job = {
      data: {
        videoId,
        attemptToken: (await failureInput(videoId, new Error())).attemptToken,
        errorMessage: 'terminal',
      },
    };

    await processor(job);
    await processor(job);

    const [settled] = await dbm.db
      .select({ status: dbm.videos.status })
      .from(dbm.videos)
      .where(eq(dbm.videos.id, videoId));
    expect(settled?.status).toBe('failed');
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('fences a replayed old settlement from a newer retry generation', async () => {
    const userId = await seedUser();
    const videoId = await seedVideo(userId, 'processing');
    const [initial] = await dbm.db
      .select({ attemptToken: dbm.videos.attemptToken })
      .from(dbm.videos)
      .where(eq(dbm.videos.id, videoId));
    if (!initial) throw new Error('video seed missing');
    const notify = vi.fn().mockResolvedValue(undefined);

    await handleVideoTerminalFailure(
      {
        videoId,
        attemptToken: initial.attemptToken,
        error: new Error('old generation failed'),
      },
      { notifyVideoFailed: notify },
    );

    const newAttemptToken = randomUUID();
    await dbm.db
      .update(dbm.videos)
      .set({ status: 'queued', error: null, attemptToken: newAttemptToken })
      .where(eq(dbm.videos.id, videoId));

    // The retained old settlement job replays after the retry commits.
    await handleVideoTerminalFailure(
      {
        videoId,
        attemptToken: initial.attemptToken,
        error: new Error('old generation replay'),
      },
      { notifyVideoFailed: notify },
    );

    const [afterOldReplay] = await dbm.db
      .select({
        status: dbm.videos.status,
        attemptToken: dbm.videos.attemptToken,
      })
      .from(dbm.videos)
      .where(eq(dbm.videos.id, videoId));
    expect(afterOldReplay).toMatchObject({
      status: 'queued',
      attemptToken: newAttemptToken,
    });
    expect(notify).toHaveBeenCalledTimes(1);

    // The current generation can still settle once and only once.
    const currentFailure = {
      videoId,
      attemptToken: newAttemptToken,
      error: new Error('new generation failed'),
    };
    await handleVideoTerminalFailure(currentFailure, {
      notifyVideoFailed: notify,
    });
    await handleVideoTerminalFailure(currentFailure, {
      notifyVideoFailed: notify,
    });
    const [settled] = await dbm.db
      .select({ status: dbm.videos.status })
      .from(dbm.videos)
      .where(eq(dbm.videos.id, videoId));
    expect(settled?.status).toBe('failed');
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it('lets a concurrent ready completion win before the terminal CAS', async () => {
    const userId = await seedUser();
    const videoId = await seedVideo(userId, 'processing');
    const notify = vi.fn();

    await handleVideoTerminalFailure(
      await failureInput(videoId, new Error('late worker failure')),
      {
        notifyVideoFailed: notify,
        beforeClaim: async () => {
          await dbm.db
            .update(dbm.videos)
            .set({ status: 'ready' })
            .where(eq(dbm.videos.id, videoId));
        },
      },
    );

    expect(notify).not.toHaveBeenCalled();
    const [v] = await dbm.db
      .select({ status: dbm.videos.status })
      .from(dbm.videos)
      .where(eq(dbm.videos.id, videoId));
    expect(v?.status).toBe('ready');
  });

  it('does not notify when the terminal CAS returns zero rows', async () => {
    const userId = await seedUser();
    const videoId = await seedVideo(userId, 'failed');
    const notify = vi.fn();

    await handleVideoTerminalFailure(
      await failureInput(videoId, new Error('duplicate failed event')),
      { notifyVideoFailed: notify },
    );

    expect(notify).not.toHaveBeenCalled();
  });

  it('releases the old assignee lock before retrying a concurrent Team reassignment', async () => {
    const ownerId = await seedUser();
    const oldAssigneeId = await seedUser();
    const newAssigneeId = await seedUser();
    const [org] = await dbm.db
      .insert(dbm.organizations)
      .values({
        ownerUserId: ownerId,
        name: 'Terminal Failure Team',
        slug: `terminal-${rnd()}`,
      })
      .returning();
    if (!org) throw new Error('org seed failed');
    await dbm.db.insert(dbm.orgMembers).values([
      { orgId: org.id, userId: ownerId, role: 'manager', status: 'active' },
      {
        orgId: org.id,
        userId: oldAssigneeId,
        role: 'agent',
        status: 'active',
      },
      {
        orgId: org.id,
        userId: newAssigneeId,
        role: 'agent',
        status: 'active',
      },
    ]);
    const [video] = await dbm.db
      .insert(dbm.videos)
      .values({
        userId: oldAssigneeId,
        orgId: org.id,
        status: 'processing',
        inputType: 'upload',
        listingMeta: { address: 'Team listing' },
      })
      .returning();
    if (!video) throw new Error('video seed failed');
    const [newAssignee] = await dbm.db
      .select({ email: dbm.users.email })
      .from(dbm.users)
      .where(eq(dbm.users.id, newAssigneeId));
    const notify = vi.fn().mockResolvedValue(undefined);
    let reassigned = false;

    await expect(
      Promise.race([
        handleVideoTerminalFailure(
          {
            videoId: video.id,
            attemptToken: video.attemptToken,
            error: new Error('terminal'),
          },
          {
            notifyVideoFailed: notify,
            beforeClaim: async () => {
              if (reassigned) return;
              reassigned = true;
              await dbm.db
                .update(dbm.videos)
                .set({ userId: newAssigneeId })
                .where(eq(dbm.videos.id, video.id));
            },
          },
        ),
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error('terminal reassignment deadlocked')),
            5_000,
          ),
        ),
      ]),
    ).resolves.toBeUndefined();

    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ to: newAssignee?.email, videoId: video.id }),
    );
  });
});

describe('failStrandedVideos', () => {
  it('fails only videos that no outbox row or live job can finish, however old they are', async () => {
    const { failStrandedVideos } = await import('../src/video-terminal-settlement.js');
    await dbm.db.delete(dbm.videos);
    const userId = await seedUser();
    const lost = await seedVideo(userId, 'processing');
    const crashed = await seedVideo(userId, 'queued');
    const waitingForHours = await seedVideo(userId, 'queued');
    const unpublished = await seedVideo(userId, 'queued');
    await seedVideo(userId, 'ready');
    await dbm.db.update(dbm.videos).set({ createdAt: new Date('2020-01-01') });

    const rows = await dbm.db.select().from(dbm.videos);
    const token = (id: string) => rows.find((r) => r.id === id)!.attemptToken;
    await dbm.db.insert(dbm.jobOutbox).values({
      topic: 'process-video',
      dedupeKey: `process-video_${unpublished}_${token(unpublished)}`,
      payload: { videoId: unpublished, attemptToken: token(unpublished) },
      availableAt: new Date(),
    });
    const jobs: Record<string, { failedReason?: string; getState(): Promise<string> }> = {
      [`process-video_${crashed}_${token(crashed)}`]: {
        failedReason: 'ffmpeg exited',
        getState: async () => 'failed',
      },
      [`process-video_${waitingForHours}_${token(waitingForHours)}`]: {
        getState: async () => 'waiting',
      },
    };

    const settled: Array<{ videoId: string; attemptToken: string; error: Error }> = [];
    const count = await failStrandedVideos({ getJob: async (id) => jobs[id] }, async (input) => {
      settled.push(input as (typeof settled)[number]);
    });

    expect(count).toBe(2);
    expect(new Map(settled.map((s) => [s.videoId, s.error.message]))).toEqual(
      new Map([
        [lost, 'video render job was lost'],
        [crashed, 'ffmpeg exited'],
      ]),
    );
    expect(settled.every((s) => s.attemptToken === token(s.videoId))).toBe(true);
    await dbm.db.delete(dbm.jobOutbox);
  });

  it('leaves a video alone while a worker renders it, even when Redis lost its job', async () => {
    const { failStrandedVideos } = await import('../src/video-terminal-settlement.js');
    await dbm.db.delete(dbm.videos);
    const videoId = await seedVideo(await seedUser(), 'processing');
    const settle = vi.fn(async () => {});
    const sweep = () => failStrandedVideos({ getJob: async () => undefined }, settle);

    await dbm.withVideoRenderLock(videoId, async () => {
      expect(await sweep()).toBe(0);
    });
    expect(settle).not.toHaveBeenCalled();
    expect(await sweep()).toBe(1);

    await expect(
      dbm.withVideoRenderLock(videoId, async () => {
        throw new Error('ffmpeg exited');
      }),
    ).rejects.toThrow('ffmpeg exited');
    expect(await dbm.isVideoRendering(videoId)).toBe(false);
  });
});

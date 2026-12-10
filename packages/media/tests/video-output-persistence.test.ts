import { afterEach, describe, expect, it, vi } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import { db, organizations, orgMembers, users, videos } from '@reeltor/db';
import { persistVideoOutputs } from '../src/video-output-persistence';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

const seededUserIds: string[] = [];
const seededOrgIds: string[] = [];
const seededVideoIds: string[] = [];

afterEach(async () => {
  if (seededVideoIds.length > 0) {
    await db.delete(videos).where(inArray(videos.id, seededVideoIds.splice(0)));
  }
  if (seededOrgIds.length > 0) {
    await db
      .delete(organizations)
      .where(inArray(organizations.id, seededOrgIds.splice(0)));
  }
  if (seededUserIds.length > 0) {
    await db.delete(users).where(inArray(users.id, seededUserIds.splice(0)));
  }
});

async function seedVideo() {
  const [user] = await db
    .insert(users)
    .values({ email: `${rnd()}@video-fence.test` })
    .returning();
  if (!user) throw new Error('user seed failed');
  const [video] = await db
    .insert(videos)
    .values({ userId: user.id, inputType: 'upload', status: 'processing' })
    .returning();
  if (!video) throw new Error('video seed failed');
  seededUserIds.push(user.id);
  seededVideoIds.push(video.id);
  return { user, video };
}

const files = {
  master16x9Path: '/tmp/master.mp4',
  portrait9x16Path: '/tmp/portrait.mp4',
  square1x1Path: '/tmp/square.mp4',
};

describe('persistVideoOutputs deletion fence', () => {
  it('compensates every uploaded object when durable persistence fails', async () => {
    const { video } = await seedVideo();
    const putFile = vi.fn().mockResolvedValue(undefined);
    const deleteObject = vi.fn().mockResolvedValue(undefined);
    const deleteStreamable = vi.fn().mockResolvedValue(undefined);

    await expect(
      persistVideoOutputs({
        videoId: video.id,
        expectedOrgId: null,
        cleanupUserIdSnapshot: video.userId,
        files,
        streamable: {
          shortcode: 'orphan-provider',
          url: 'https://streamable.com/orphan-provider',
        },
        deps: {
          putFile,
          deleteObject,
          deleteStreamable,
          afterExternalWrites: async () => {
            throw new Error('db persistence failed');
          },
        },
      }),
    ).rejects.toThrow('db persistence failed');

    expect(putFile).toHaveBeenCalledTimes(4);
    expect(deleteObject.mock.calls.map(([key]) => key)).toEqual(
      putFile.mock.calls.map(([key]) => key),
    );
    expect(deleteStreamable).toHaveBeenCalledWith('orphan-provider');
    const [row] = await db.select().from(videos).where(eq(videos.id, video.id));
    expect(row).toMatchObject({
      status: 'processing',
      outputMasterR2Key: null,
      outputPortraitR2Key: null,
    });
  });

  it('deletes the deterministic candidate when R2 commits and then throws', async () => {
    const { user, video } = await seedVideo();
    const putFile = vi
      .fn()
      .mockRejectedValue(new Error('response lost after provider commit'));
    const deleteObject = vi.fn().mockResolvedValue(undefined);

    await expect(
      persistVideoOutputs({
        videoId: video.id,
        expectedOrgId: null,
        cleanupUserIdSnapshot: user.id,
        files,
        streamable: null,
        deps: { putFile, deleteObject },
      }),
    ).rejects.toThrow('response lost after provider commit');

    expect(putFile).toHaveBeenCalledTimes(1);
    expect(deleteObject).toHaveBeenCalledWith(putFile.mock.calls[0]?.[0]);
  });

  it('commits keys before account deletion can inventory the video', async () => {
    const { user, video } = await seedVideo();
    let release!: () => void;
    let reached!: () => void;
    const reachedPromise = new Promise<void>((resolve) => (reached = resolve));
    const releasePromise = new Promise<void>((resolve) => (release = resolve));
    let inventory: typeof videos.$inferSelect | undefined;
    let outputs: Awaited<ReturnType<typeof persistVideoOutputs>> | undefined;

    const persist = persistVideoOutputs({
      videoId: video.id,
      expectedOrgId: null,
      cleanupUserIdSnapshot: user.id,
      files,
      streamable: null,
      deps: {
        putFile: vi.fn().mockResolvedValue(undefined),
        deleteObject: vi.fn().mockResolvedValue(undefined),
        afterExternalWrites: async () => {
          reached();
          await releasePromise;
        },
      },
    }).then((result) => {
      outputs = result;
    });
    await reachedPromise;
    const deletion = db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`account-delete:${user.id}`}, 0))`,
      );
      [inventory] = await tx
        .select()
        .from(videos)
        .where(eq(videos.id, video.id));
      await tx.delete(users).where(eq(users.id, user.id));
    });
    release();
    await Promise.all([persist, deletion]);

    expect(inventory).toMatchObject({
      status: 'ready',
      outputMasterR2Key: outputs!.masterKey,
      outputPortraitR2Key: outputs!.portraitKey,
      r2Key9x16: outputs!.key9x16,
      r2Key1x1: outputs!.key1x1,
    });
  });

  it('durably enqueues any compensation that the providers reject', async () => {
    const { user, video } = await seedVideo();
    const enqueueCleanup = vi.fn().mockResolvedValue(undefined);

    await expect(
      persistVideoOutputs({
        videoId: video.id,
        expectedOrgId: null,
        cleanupUserIdSnapshot: user.id,
        files,
        streamable: {
          shortcode: 'retry-provider',
          url: 'https://streamable.com/retry-provider',
        },
        deps: {
          putFile: vi.fn().mockResolvedValue(undefined),
          deleteObject: vi.fn().mockRejectedValue(new Error('r2 unavailable')),
          deleteStreamable: vi
            .fn()
            .mockRejectedValue(new Error('streamable unavailable')),
          enqueueCleanup,
          afterExternalWrites: async () => {
            throw new Error('commit failed');
          },
        },
      }),
    ).rejects.toThrow('commit failed');

    expect(enqueueCleanup).toHaveBeenCalledTimes(1);
    const queued = enqueueCleanup.mock.calls[0]?.[1] as {
      r2Keys: string[];
      streamableShortcodes: string[];
    };
    expect(queued.streamableShortcodes).toEqual(['retry-provider']);
    expect(queued.r2Keys.map((key) => key.split('/').at(-1))).toEqual([
      'master.mp4',
      'portrait.mp4',
      '9x16.mp4',
      '1x1.mp4',
    ]);
    expect(
      queued.r2Keys.every((key) => key.startsWith(`videos/${video.id}/`)),
    ).toBe(true);
    expect(
      new Set(queued.r2Keys.map((key) => key.split('/')[2])).size,
    ).toBe(1);
  });

  it('persists null WhatsApp and unbranded keys when optional files are omitted', async () => {
    const { user, video } = await seedVideo();
    const putFile = vi.fn().mockResolvedValue(undefined);

    const out = await persistVideoOutputs({
      videoId: video.id,
      expectedOrgId: null,
      cleanupUserIdSnapshot: user.id,
      files,
      streamable: null,
      deps: { putFile, deleteObject: vi.fn().mockResolvedValue(undefined) },
    });

    expect(out.whatsappKey).toBeNull();
    expect(out.unbrandedKey).toBeNull();
    expect(putFile).toHaveBeenCalledTimes(4);
    const [row] = await db.select().from(videos).where(eq(videos.id, video.id));
    expect(row).toMatchObject({
      r2KeyWhatsapp: null,
      r2Key16x9Unbranded: null,
      whatsappCutBytes: null,
      whatsappCutSeconds: null,
    });
  });

  it('uploads and persists WhatsApp and unbranded derivatives when present', async () => {
    const { user, video } = await seedVideo();
    const putFile = vi.fn().mockResolvedValue(undefined);

    const out = await persistVideoOutputs({
      videoId: video.id,
      expectedOrgId: null,
      cleanupUserIdSnapshot: user.id,
      files: {
        ...files,
        whatsappPath: '/tmp/wa.mp4',
        whatsappBytes: 1_500_000,
        whatsappSeconds: 28.4,
        master16x9UnbrandedPath: '/tmp/unbranded.mp4',
      },
      streamable: null,
      deps: { putFile, deleteObject: vi.fn().mockResolvedValue(undefined) },
    });

    expect(out.whatsappKey).toMatch(/whatsapp\.mp4$/);
    expect(out.unbrandedKey).toMatch(/unbranded_16x9\.mp4$/);
    expect(putFile).toHaveBeenCalledTimes(6);
    const [row] = await db.select().from(videos).where(eq(videos.id, video.id));
    expect(row).toMatchObject({
      r2KeyWhatsapp: out.whatsappKey,
      r2Key16x9Unbranded: out.unbrandedKey,
      whatsappCutBytes: 1_500_000,
      whatsappCutSeconds: 28,
    });
  });

  it('uses a new output generation so queued cleanup cannot delete retry outputs', async () => {
    const { user, video } = await seedVideo();
    const enqueueCleanup = vi.fn().mockResolvedValue(undefined);

    await expect(
      persistVideoOutputs({
        videoId: video.id,
        expectedOrgId: null,
        cleanupUserIdSnapshot: user.id,
        files,
        streamable: null,
        deps: {
          putFile: vi.fn().mockResolvedValue(undefined),
          deleteObject: vi.fn().mockRejectedValue(new Error('R2 unavailable')),
          enqueueCleanup,
          afterExternalWrites: async () => {
            throw new Error('first generation persistence failed');
          },
        },
      }),
    ).rejects.toThrow('first generation persistence failed');
    const failedKeys = (
      enqueueCleanup.mock.calls[0]?.[1] as { r2Keys: string[] }
    ).r2Keys;

    const live = await persistVideoOutputs({
      videoId: video.id,
      expectedOrgId: null,
      cleanupUserIdSnapshot: user.id,
      files,
      streamable: null,
      deps: {
        putFile: vi.fn().mockResolvedValue(undefined),
        deleteObject: vi.fn().mockResolvedValue(undefined),
      },
    });
    const liveKeys = [
      live.masterKey,
      live.portraitKey,
      live.key9x16,
      live.key1x1,
    ];

    expect(failedKeys).toHaveLength(4);
    expect(liveKeys.every((key) => !failedKeys.includes(key))).toBe(true);
    const [row] = await db.select().from(videos).where(eq(videos.id, video.id));
    expect(row).toMatchObject({
      status: 'ready',
      outputMasterR2Key: live.masterKey,
      outputPortraitR2Key: live.portraitKey,
      r2Key9x16: live.key9x16,
      r2Key1x1: live.key1x1,
    });
  });

  it('retries the fence against the current Team assignee before uploading', async () => {
    const [owner] = await db
      .insert(users)
      .values({ email: `${rnd()}@video-fence.test` })
      .returning();
    const [agent] = await db
      .insert(users)
      .values({ email: `${rnd()}@video-fence.test` })
      .returning();
    if (!owner || !agent) throw new Error('team users seed failed');
    const [org] = await db
      .insert(organizations)
      .values({
        ownerUserId: owner.id,
        name: 'Fence Team',
        slug: `fence-${rnd()}`,
      })
      .returning();
    if (!org) throw new Error('team org seed failed');
    await db.insert(orgMembers).values([
      {
        orgId: org.id,
        userId: owner.id,
        role: 'manager',
        status: 'active',
      },
      {
        orgId: org.id,
        userId: agent.id,
        role: 'agent',
        status: 'active',
      },
    ]);
    const [video] = await db
      .insert(videos)
      .values({
        userId: agent.id,
        orgId: org.id,
        inputType: 'upload',
        status: 'processing',
      })
      .returning();
    if (!video) throw new Error('team video seed failed');
    seededUserIds.push(owner.id, agent.id);
    seededOrgIds.push(org.id);
    seededVideoIds.push(video.id);

    let releaseObserved!: () => void;
    const mayContinue = new Promise<void>((resolve) => {
      releaseObserved = resolve;
    });
    let reportObserved!: () => void;
    const staleAssigneeObserved = new Promise<void>((resolve) => {
      reportObserved = resolve;
    });
    const observed: string[] = [];
    const fenced: string[] = [];
    const putFile = vi.fn().mockResolvedValue(undefined);

    const persistence = persistVideoOutputs({
      videoId: video.id,
      expectedOrgId: org.id,
      cleanupUserIdSnapshot: agent.id,
      files,
      streamable: null,
      deps: {
        putFile,
        deleteObject: vi.fn().mockResolvedValue(undefined),
        onAssigneeObserved: async (userId) => {
          observed.push(userId);
          if (observed.length === 1) {
            reportObserved();
            await mayContinue;
          }
        },
        onFenceAcquired: async (userId) => {
          fenced.push(userId);
        },
      },
    });

    await Promise.race([
      staleAssigneeObserved,
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error('stale assignee was not observed')),
          250,
        ),
      ),
    ]);
    await db
      .update(videos)
      .set({ userId: owner.id })
      .where(eq(videos.id, video.id));
    releaseObserved();
    await persistence;

    const [ready] = await db
      .select()
      .from(videos)
      .where(eq(videos.id, video.id));
    expect(ready).toMatchObject({ userId: owner.id, status: 'ready' });
    expect(observed).toEqual([agent.id, owner.id]);
    expect(fenced).toEqual([agent.id, owner.id]);
    expect(putFile).toHaveBeenCalledTimes(4);
  });
});

import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from './client';
import { dataCleanupJobs, users } from './schema';
import {
  claimCleanupJobs,
  cleanupBackoffMs,
  completeCleanupJob,
  enqueueCleanupJobs,
  failCleanupJob,
  MAX_CLEANUP_ATTEMPTS,
  CLEANUP_BACKOFF_BASE_MS,
  CLEANUP_LEASE_MS,
} from './data-cleanup-jobs';

async function seedUser() {
  const [u] = await db
    .insert(users)
    .values({ email: `${Math.random().toString(36).slice(2)}@test.local` })
    .returning();
  return u!;
}

async function enqueue(
  jobs: Parameters<typeof enqueueCleanupJobs>[1],
): Promise<void> {
  await db.transaction(async (tx) => {
    await enqueueCleanupJobs(tx, jobs);
  });
}

beforeEach(async () => {
  // Jobs intentionally survive user delete, so prior tests leave orphans.
  await db.delete(dataCleanupJobs);
});

describe('cleanupBackoffMs', () => {
  it('grows exponentially from the base delay and caps at one hour', () => {
    expect(cleanupBackoffMs(1)).toBe(CLEANUP_BACKOFF_BASE_MS);
    expect(cleanupBackoffMs(2)).toBe(CLEANUP_BACKOFF_BASE_MS * 2);
    expect(cleanupBackoffMs(3)).toBe(CLEANUP_BACKOFF_BASE_MS * 4);
    expect(cleanupBackoffMs(20)).toBe(60 * 60 * 1000);
  });
});

describe('data cleanup jobs', () => {
  it('enqueues jobs inside a transaction', async () => {
    const u = await seedUser();
    const userId = u.id;
    await enqueue([
      {
        userIdSnapshot: userId,
        kind: 'r2_delete',
        payload: { keys: [`users/${userId}/a.png`] },
      },
      {
        userIdSnapshot: userId,
        kind: 'provider_delete',
        payload: { stripeCustomerId: 'cus_test' },
      },
    ]);

    const rows = await db
      .select()
      .from(dataCleanupJobs)
      .where(eq(dataCleanupJobs.userIdSnapshot, userId));
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.status === 'pending')).toBe(true);
    expect(rows.every((r) => r.attempts === 0)).toBe(true);
    expect(rows.map((r) => r.kind).sort()).toEqual([
      'provider_delete',
      'r2_delete',
    ]);
  });

  it('claims due pending jobs and increments attempts', async () => {
    const u = await seedUser();
    const now = new Date('2026-07-10T12:00:00.000Z');
    await enqueue([
      {
        userIdSnapshot: u.id,
        kind: 'provider_delete',
        payload: { provider: 'kapso', sessionId: 'sess_1' },
        availableAt: now,
      },
      {
        userIdSnapshot: u.id,
        kind: 'r2_delete',
        payload: { keys: ['future'] },
        availableAt: new Date(now.getTime() + 60_000),
      },
    ]);

    const claimed = (
      await claimCleanupJobs({
        limit: 50,
        workerId: 'worker-a',
        now,
      })
    ).filter((j) => j.userIdSnapshot === u.id);
    expect(claimed).toHaveLength(1);
    expect(claimed[0]!.status).toBe('running');
    expect(claimed[0]!.attempts).toBe(1);
    expect(claimed[0]!.kind).toBe('provider_delete');

    const again = (
      await claimCleanupJobs({
        limit: 50,
        workerId: 'worker-a',
        now,
      })
    ).filter((j) => j.userIdSnapshot === u.id);
    expect(again).toHaveLength(0);
  });

  it('reclaims a job whose worker died once its lease runs out', async () => {
    const u = await seedUser();
    const now = new Date('2026-07-10T12:30:00.000Z');
    await enqueue([
      { userIdSnapshot: u.id, kind: 'r2_delete', payload: { keys: ['a'] }, availableAt: now },
    ]);
    const claimAt = (ms: number) =>
      claimCleanupJobs({ limit: 5, workerId: 'w', now: new Date(now.getTime() + ms) });

    expect(await claimAt(0)).toHaveLength(1);
    expect(await claimAt(CLEANUP_LEASE_MS - 1000)).toHaveLength(0);
    const [reclaimed] = await claimAt(CLEANUP_LEASE_MS);
    expect(reclaimed).toMatchObject({ status: 'running', attempts: 2 });
    await completeCleanupJob(reclaimed!.id);
    expect(await claimAt(CLEANUP_LEASE_MS * 3)).toHaveLength(0);
  });

  it('concurrent claims never return the same job id (SKIP LOCKED)', async () => {
    const u = await seedUser();
    const now = new Date('2026-07-10T13:00:00.000Z');
    const jobs = Array.from({ length: 6 }, (_, i) => ({
      userIdSnapshot: u.id,
      kind: 'r2_delete' as const,
      payload: { keys: [`k-${i}`] },
      availableAt: now,
    }));
    await enqueue(jobs);

    const [a, b] = await Promise.all([
      claimCleanupJobs({ limit: 4, workerId: 'w1', now }),
      claimCleanupJobs({ limit: 4, workerId: 'w2', now }),
    ]);

    const oursA = a.filter((j) => j.userIdSnapshot === u.id);
    const oursB = b.filter((j) => j.userIdSnapshot === u.id);
    const ids = [...oursA, ...oursB].map((j) => j.id);
    // No double-claim across concurrent workers (SKIP LOCKED).
    expect(new Set(ids).size).toBe(ids.length);
    // Together they drain this fixture's jobs (limits 4+4 cover 6).
    expect(ids).toHaveLength(6);
    expect(new Set([...oursA.map((j) => j.id)]).size).toBe(oursA.length);
    expect(new Set([...oursB.map((j) => j.id)]).size).toBe(oursB.length);
  });

  it('completeCleanupJob marks a running job succeeded', async () => {
    const u = await seedUser();
    const now = new Date('2026-07-10T14:00:00.000Z');
    await enqueue([
      {
        userIdSnapshot: u.id,
        kind: 'provider_delete',
        payload: { stripeCustomerId: 'cus_ok' },
        availableAt: now,
      },
    ]);
    const [job] = await claimCleanupJobs({
      limit: 1,
      workerId: 'worker-a',
      now,
    });
    expect(job).toBeDefined();

    await completeCleanupJob(job!.id);

    const [row] = await db
      .select()
      .from(dataCleanupJobs)
      .where(eq(dataCleanupJobs.id, job!.id));
    expect(row!.status).toBe('succeeded');
    expect(row!.completedAt).toBeInstanceOf(Date);
    expect(row!.lastError).toBeNull();
  });

  it('failCleanupJob requeues with exponential availableAt before terminal failure', async () => {
    const u = await seedUser();
    const t0 = new Date('2026-07-10T15:00:00.000Z');
    await enqueue([
      {
        userIdSnapshot: u.id,
        kind: 'r2_delete',
        payload: { keys: ['retry-me'] },
        availableAt: t0,
      },
    ]);

    const [first] = await claimCleanupJobs({
      limit: 1,
      workerId: 'worker-a',
      now: t0,
    });
    expect(first!.attempts).toBe(1);

    await failCleanupJob(first!.id, 'r2 503', t0);

    const [afterFail] = await db
      .select()
      .from(dataCleanupJobs)
      .where(eq(dataCleanupJobs.id, first!.id));
    expect(afterFail!.status).toBe('pending');
    expect(afterFail!.lastError).toBe('r2 503');
    expect(afterFail!.availableAt.getTime()).toBe(
      t0.getTime() + cleanupBackoffMs(1),
    );

    // Still not due — our job must not be reclaimable yet.
    const notYet = await claimCleanupJobs({
      limit: 50,
      workerId: 'worker-a',
      now: t0,
    });
    expect(notYet.some((j) => j.id === first!.id)).toBe(false);

    // After backoff, reclaim and burn remaining attempts to terminal.
    let now = afterFail!.availableAt;
    for (let attempt = 2; attempt <= MAX_CLEANUP_ATTEMPTS; attempt += 1) {
      const claimedBatch = await claimCleanupJobs({
        limit: 50,
        workerId: 'worker-a',
        now,
      });
      const claimed = claimedBatch.find((j) => j.id === first!.id);
      expect(claimed).toBeDefined();
      expect(claimed!.attempts).toBe(attempt);
      await failCleanupJob(claimed!.id, `fail-${attempt}`, now);
      const [row] = await db
        .select()
        .from(dataCleanupJobs)
        .where(eq(dataCleanupJobs.id, first!.id));
      if (attempt < MAX_CLEANUP_ATTEMPTS) {
        expect(row!.status).toBe('pending');
        now = row!.availableAt;
      } else {
        expect(row!.status).toBe('failed');
        expect(row!.completedAt).toBeInstanceOf(Date);
        expect(row!.lastError).toBe(`fail-${attempt}`);
      }
    }

    const late = await claimCleanupJobs({
      limit: 50,
      workerId: 'worker-a',
      now: new Date(now.getTime() + 86_400_000),
    });
    expect(late.some((j) => j.id === first!.id)).toBe(false);
  });

  it('cleanup jobs survive user deletion (no FK)', async () => {
    const u = await seedUser();
    const userId = u.id;
    await enqueue([
      {
        userIdSnapshot: userId,
        kind: 'r2_delete',
        payload: { keys: [`users/${userId}/gone.png`] },
      },
      {
        userIdSnapshot: userId,
        kind: 'provider_delete',
        payload: { provider: 'kapso', sessionId: 'sess_gone' },
      },
    ]);

    await db.delete(users).where(eq(users.id, userId));

    const surviving = await db
      .select()
      .from(dataCleanupJobs)
      .where(eq(dataCleanupJobs.userIdSnapshot, userId));
    expect(surviving).toHaveLength(2);
    expect(surviving.every((r) => r.status === 'pending')).toBe(true);

    const claimed = await claimCleanupJobs({
      limit: 10,
      workerId: 'worker-post-delete',
      now: new Date(),
    });
    const ours = claimed.filter((j) => j.userIdSnapshot === userId);
    expect(ours).toHaveLength(2);
  });
});

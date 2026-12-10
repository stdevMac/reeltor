import { describe, it, expect, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from './client';
import { jobOutbox, users } from './schema';
import {
  OUTBOX_LEASE_MS,
  OUTBOX_MAX_ATTEMPTS,
  claimOutbox,
  insertOutbox,
  markOutboxFailed,
  markOutboxPublished,
  markOutboxTerminalFailed,
  outboxBackoffMs,
  releaseOutboxClaims,
} from './job-outbox';

describe('transactional job outbox', () => {
  beforeEach(async () => {
    await db.delete(jobOutbox);
    await db.delete(users);
  });

  it('commits domain row and outbox row atomically', async () => {
    const now = new Date('2026-07-10T12:00:00Z');
    const userId = await db.transaction(async (tx) => {
      const [u] = await tx
        .insert(users)
        .values({ email: 'outbox-atomic@test.local' })
        .returning({ id: users.id });
      if (!u) throw new Error('user insert failed');
      await insertOutbox(tx, {
        topic: 'scrape-listing',
        dedupeKey: `scrape-listing:${u.id}`,
        payload: { importId: u.id, url: 'https://example.com/listing/1' },
        availableAt: now,
      });
      return u.id;
    });

    const [user] = await db.select().from(users).where(eq(users.id, userId));
    const rows = await db.select().from(jobOutbox);
    expect(user?.email).toBe('outbox-atomic@test.local');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      topic: 'scrape-listing',
      dedupeKey: `scrape-listing:${userId}`,
      status: 'pending',
      attempts: 0,
      payload: { importId: userId, url: 'https://example.com/listing/1' },
    });
  });

  it('rolls back outbox insert when the domain transaction fails', async () => {
    const now = new Date('2026-07-10T12:00:00Z');
    await expect(
      db.transaction(async (tx) => {
        const [u] = await tx
          .insert(users)
          .values({ email: 'outbox-rollback@test.local' })
          .returning({ id: users.id });
        if (!u) throw new Error('user insert failed');
        await insertOutbox(tx, {
          topic: 'import-photos',
          dedupeKey: `import-photos:${u.id}`,
          payload: { listingId: u.id },
          availableAt: now,
        });
        throw new Error('simulated crash after domain+outbox write');
      }),
    ).rejects.toThrow(/simulated crash/);

    expect(await db.select().from(users)).toHaveLength(0);
    expect(await db.select().from(jobOutbox)).toHaveLength(0);
  });

  it('claims with FOR UPDATE SKIP LOCKED without overlapping rows', async () => {
    const now = new Date('2026-07-10T12:00:00Z');
    await db.transaction(async (tx) => {
      for (let i = 0; i < 10; i++) {
        await insertOutbox(tx, {
          topic: 'classify-photo',
          dedupeKey: `classify-photo:photo-${i}`,
          payload: { photoId: `photo-${i}` },
          availableAt: now,
        });
      }
    });

    const [a, b] = await Promise.all([
      claimOutbox({ workerId: 'worker-a', limit: 6, now }),
      claimOutbox({ workerId: 'worker-b', limit: 6, now }),
    ]);

    const ids = [...a, ...b].map((r) => r.id);
    expect(ids).toHaveLength(10);
    expect(new Set(ids).size).toBe(10);
    expect(a.every((r) => r.status === 'publishing')).toBe(true);
    expect(b.every((r) => r.status === 'publishing')).toBe(true);
    expect(a.every((r) => r.attempts === 1)).toBe(true);
    expect(b.every((r) => r.attempts === 1)).toBe(true);
    expect(a.every((r) => r.claimedBy === 'worker-a')).toBe(true);
    expect(b.every((r) => r.claimedBy === 'worker-b')).toBe(true);
    expect(
      [...a, ...b].every((r) =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          r.claimToken ?? '',
        ),
      ),
    ).toBe(true);

    const empty = await claimOutbox({
      workerId: 'worker-c',
      limit: 5,
      now,
    });
    expect(empty).toHaveLength(0);
  });

  it('recovers expired publishing leases on the next claim', async () => {
    const t0 = new Date('2026-07-10T12:00:00Z');
    await db.transaction(async (tx) => {
      await insertOutbox(tx, {
        topic: 'scrape-listing',
        dedupeKey: 'scrape-listing:lease-1',
        payload: { importId: 'imp-1' },
        availableAt: t0,
      });
    });

    const [first] = await claimOutbox({
      workerId: 'worker-dead',
      limit: 1,
      now: t0,
    });
    expect(first?.status).toBe('publishing');
    expect(first?.attempts).toBe(1);
    expect(first?.claimedAt?.getTime()).toBe(t0.getTime());
    expect(first?.claimedBy).toBe('worker-dead');
    expect(first?.claimToken).toBeTruthy();
    expect(first?.availableAt.getTime()).toBe(t0.getTime() + OUTBOX_LEASE_MS);

    // Still within lease — another worker must not steal it.
    const midLease = new Date(t0.getTime() + OUTBOX_LEASE_MS - 1);
    expect(
      await claimOutbox({ workerId: 'worker-other', limit: 1, now: midLease }),
    ).toHaveLength(0);

    // After lease expiry the row is reclaimable.
    const afterLease = new Date(t0.getTime() + OUTBOX_LEASE_MS);
    const [second] = await claimOutbox({
      workerId: 'worker-recover',
      limit: 1,
      now: afterLease,
    });
    expect(second?.id).toBe(first?.id);
    expect(second?.status).toBe('publishing');
    expect(second?.attempts).toBe(2);
    expect(second?.claimedAt?.getTime()).toBe(afterLease.getTime());
    expect(second?.claimedBy).toBe('worker-recover');
    expect(second?.claimToken).not.toBe(first?.claimToken);
  });

  it('fences a stale owner after another worker reclaims its expired lease', async () => {
    const t0 = new Date('2026-07-10T12:00:00Z');
    await db.transaction(async (tx) => {
      await insertOutbox(tx, {
        topic: 'scrape-listing',
        dedupeKey: 'scrape-listing:claim-fencing',
        payload: { importId: 'imp-fencing' },
        availableAt: t0,
      });
    });

    const [workerA] = await claimOutbox({
      workerId: 'worker-a',
      limit: 1,
      now: t0,
    });
    if (!workerA?.claimToken) throw new Error('worker-a claim missing token');

    const reclaimedAt = new Date(t0.getTime() + OUTBOX_LEASE_MS);
    const [workerB] = await claimOutbox({
      workerId: 'worker-b',
      limit: 1,
      now: reclaimedAt,
    });
    if (!workerB?.claimToken) throw new Error('worker-b claim missing token');

    expect(workerA.claimToken).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(workerB.claimToken).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(workerA.claimedBy).toBe('worker-a');
    expect(workerB.claimedBy).toBe('worker-b');
    expect(workerB.claimToken).not.toBe(workerA.claimToken);

    await expect(
      markOutboxFailed(
        workerA.id,
        workerA.claimToken,
        'stale failure',
        reclaimedAt,
      ),
    ).rejects.toMatchObject({ id: workerA.id });
    await expect(
      markOutboxPublished(workerA.id, workerA.claimToken, reclaimedAt),
    ).rejects.toMatchObject({ id: workerA.id });
    await expect(
      releaseOutboxClaims(
        [{ id: workerA.id, claimToken: workerA.claimToken }],
        reclaimedAt,
      ),
    ).rejects.toMatchObject({ id: workerA.id });

    const [stillOwnedByB] = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.id, workerB.id));
    expect(stillOwnedByB).toMatchObject({
      status: 'publishing',
      claimedBy: 'worker-b',
      claimToken: workerB.claimToken,
    });

    await markOutboxPublished(
      workerB.id,
      workerB.claimToken,
      new Date(reclaimedAt.getTime() + 1),
    );
    const [published] = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.id, workerB.id));
    expect(published).toMatchObject({
      status: 'published',
      claimedBy: null,
      claimToken: null,
    });
  });

  it('schedules exponential backoff after a non-terminal failure', async () => {
    const t0 = new Date('2026-07-10T12:00:00Z');
    await db.transaction(async (tx) => {
      await insertOutbox(tx, {
        topic: 'import-photos',
        dedupeKey: 'import-photos:backoff',
        payload: { listingId: 'L1' },
        availableAt: t0,
      });
    });

    const [claimed] = await claimOutbox({
      workerId: 'w1',
      limit: 1,
      now: t0,
    });
    if (!claimed) throw new Error('expected claim');

    await markOutboxFailed(
      claimed.id,
      claimed.claimToken!,
      'redis unavailable',
      t0,
    );

    const [row] = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.id, claimed.id));
    expect(row?.status).toBe('pending');
    expect(row?.lastError).toBe('redis unavailable');
    expect(row?.claimedAt).toBeNull();
    expect(row?.claimedBy).toBeNull();
    expect(row?.claimToken).toBeNull();
    expect(row?.attempts).toBe(1);
    expect(row?.availableAt.getTime()).toBe(t0.getTime() + outboxBackoffMs(1));

    // Not available until backoff elapses.
    expect(
      await claimOutbox({
        workerId: 'w1',
        limit: 1,
        now: new Date(row!.availableAt.getTime() - 1),
      }),
    ).toHaveLength(0);

    const [retried] = await claimOutbox({
      workerId: 'w1',
      limit: 1,
      now: row!.availableAt,
    });
    expect(retried?.id).toBe(claimed.id);
    expect(retried?.attempts).toBe(2);
  });

  it('dedupes on dedupe_key so only one outbox row exists', async () => {
    const now = new Date('2026-07-10T12:00:00Z');
    await db.transaction(async (tx) => {
      await insertOutbox(tx, {
        topic: 'scrape-listing',
        dedupeKey: 'scrape-listing:same',
        payload: { importId: 'first' },
        availableAt: now,
      });
      await insertOutbox(tx, {
        topic: 'scrape-listing',
        dedupeKey: 'scrape-listing:same',
        payload: { importId: 'second' },
        availableAt: now,
      });
    });

    const rows = await db.select().from(jobOutbox);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload).toEqual({ importId: 'first' });
  });

  it('marks a claimed row published on success', async () => {
    const t0 = new Date('2026-07-10T12:00:00Z');
    await db.transaction(async (tx) => {
      await insertOutbox(tx, {
        topic: 'classify-photo',
        dedupeKey: 'classify-photo:ok',
        payload: { photoId: 'p1' },
        availableAt: t0,
      });
    });

    const [claimed] = await claimOutbox({
      workerId: 'publisher',
      limit: 1,
      now: t0,
    });
    if (!claimed) throw new Error('expected claim');

    const publishedAt = new Date('2026-07-10T12:00:05Z');
    await markOutboxPublished(claimed.id, claimed.claimToken!, publishedAt);

    const [row] = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.id, claimed.id));
    expect(row?.status).toBe('published');
    expect(row?.publishedAt?.getTime()).toBe(publishedAt.getTime());
    expect(row?.lastError).toBeNull();
    expect(row?.claimedAt).toBeNull();
    expect(row?.claimedBy).toBeNull();
    expect(row?.claimToken).toBeNull();

    // Already published — not reclaimed.
    expect(
      await claimOutbox({
        workerId: 'publisher',
        limit: 1,
        now: new Date(publishedAt.getTime() + OUTBOX_LEASE_MS * 2),
      }),
    ).toHaveLength(0);

    // A cleared claim token no longer proves ownership, even for a replay from
    // the worker that completed the original publish.
    await expect(
      markOutboxPublished(
        claimed.id,
        claimed.claimToken!,
        new Date('2026-07-10T12:00:06Z'),
      ),
    ).rejects.toMatchObject({ id: claimed.id });
    const [again] = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.id, claimed.id));
    expect(again?.status).toBe('published');
    expect(again?.publishedAt?.getTime()).toBe(publishedAt.getTime());
  });

  it('marks terminal failure after max attempts and keeps it visible', async () => {
    const t0 = new Date('2026-07-10T12:00:00Z');
    await db.transaction(async (tx) => {
      await insertOutbox(tx, {
        topic: 'scrape-listing',
        dedupeKey: 'scrape-listing:terminal',
        payload: { importId: 'dead' },
        availableAt: t0,
      });
    });

    let id: string | undefined;
    let clock = t0;
    for (let i = 0; i < OUTBOX_MAX_ATTEMPTS; i++) {
      const claimed = await claimOutbox({
        workerId: 'publisher',
        limit: 1,
        now: clock,
      });
      expect(claimed).toHaveLength(1);
      id = claimed[0]!.id;
      expect(claimed[0]!.attempts).toBe(i + 1);
      await markOutboxFailed(
        id,
        claimed[0]!.claimToken!,
        `fail-${i + 1}`,
        clock,
      );
      if (i < OUTBOX_MAX_ATTEMPTS - 1) {
        const [row] = await db
          .select()
          .from(jobOutbox)
          .where(eq(jobOutbox.id, id));
        expect(row?.status).toBe('pending');
        clock = row!.availableAt;
      }
    }

    const [terminal] = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.id, id!));
    expect(terminal?.status).toBe('failed');
    expect(terminal?.attempts).toBe(OUTBOX_MAX_ATTEMPTS);
    expect(terminal?.lastError).toBe(`fail-${OUTBOX_MAX_ATTEMPTS}`);
    expect(terminal?.publishedAt).toBeNull();
    expect(terminal?.claimedAt).toBeNull();
    expect(terminal?.claimedBy).toBeNull();
    expect(terminal?.claimToken).toBeNull();

    // Terminal failures stay out of the claim set forever.
    expect(
      await claimOutbox({
        workerId: 'publisher',
        limit: 10,
        now: new Date(clock.getTime() + 365 * 24 * 60 * 60 * 1000),
      }),
    ).toHaveLength(0);
  });

  it.each([
    'process-video',
    'video-terminal-settlement',
    'viewing-notification',
    'wa-outbound',
    'viewing-reminder',
  ] as const)(
    'keeps transient %s publish failures claimable past the normal attempt cap',
    async (topic) => {
      const t0 = new Date('2026-07-10T12:00:00Z');
      await db.transaction(async (tx) => {
        await insertOutbox(tx, {
          topic,
          dedupeKey: `${topic}:money-critical-retry`,
          payload: { videoId: 'video-money-critical' },
          availableAt: t0,
        });
      });

      let clock = t0;
      let id: string | undefined;
      for (let i = 0; i < OUTBOX_MAX_ATTEMPTS + 2; i++) {
        const [claimed] = await claimOutbox({
          workerId: 'money-critical-publisher',
          limit: 1,
          now: clock,
        });
        expect(claimed?.attempts).toBe(i + 1);
        if (!claimed?.claimToken) throw new Error('expected owned claim');
        id = claimed.id;
        await markOutboxFailed(
          claimed.id,
          claimed.claimToken,
          `transient-${i + 1}`,
          clock,
        );
        const [pending] = await db
          .select()
          .from(jobOutbox)
          .where(eq(jobOutbox.id, claimed.id));
        expect(pending?.status).toBe('pending');
        clock = pending!.availableAt;
      }

      const [eventuallyPublished] = await claimOutbox({
        workerId: 'money-critical-publisher',
        limit: 1,
        now: clock,
      });
      expect(eventuallyPublished?.id).toBe(id);
      expect(eventuallyPublished?.attempts).toBe(OUTBOX_MAX_ATTEMPTS + 3);
      await markOutboxPublished(
        eventuallyPublished!.id,
        eventuallyPublished!.claimToken!,
        clock,
      );

      const [published] = await db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.id, id!));
      expect(published?.status).toBe('published');
    },
  );

  it('terminal-fails a malformed money-critical event and clears its ownership', async () => {
    const now = new Date('2026-07-10T12:00:00Z');
    await db.transaction(async (tx) => {
      await insertOutbox(tx, {
        topic: 'video-terminal-settlement',
        dedupeKey: 'video-terminal-settlement:malformed',
        payload: { videoId: 123 },
        availableAt: now,
      });
    });
    const [claimed] = await claimOutbox({
      workerId: 'publisher-terminal',
      limit: 1,
      now,
    });
    if (!claimed?.claimToken) throw new Error('expected owned claim');

    await markOutboxTerminalFailed(
      claimed.id,
      claimed.claimToken,
      'malformed payload',
    );

    const [failed] = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.id, claimed.id));
    expect(failed).toMatchObject({
      status: 'failed',
      lastError: 'malformed payload',
      claimedAt: null,
      claimedBy: null,
      claimToken: null,
    });
  });

  it('rejects unknown topics', async () => {
    await expect(
      db.transaction(async (tx) => {
        await insertOutbox(tx, {
          // @ts-expect-error intentional invalid topic
          topic: 'not-a-topic',
          dedupeKey: 'bad',
          payload: {},
        });
      }),
    ).rejects.toThrow(/invalid outbox topic/);
  });
});

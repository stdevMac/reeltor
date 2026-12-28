/**
 * Coverage for `maybeCelebrateFirstLead` — the once-per-user first-lead
 * celebration gate. The original 338-line suite
 * (apps/web/tests/first-lead-celebration.test.ts) was deleted with the old
 * contact form (commit bc2761f); the new listing-chat route test mocks this
 * function wholesale, leaving its semantics unverified. This file restores
 * the focused coverage by driving the gate directly against the real test
 * Postgres, mocking ONLY the outbound notify.
 *
 * What we assert:
 *   1. First call atomically claims (NULL → now()) and fires notify once;
 *      a second call is a no-op (the UPDATE … WHERE … IS NULL claim loses).
 *   2. Two back-to-back calls → exactly one notify (single-winner claim).
 *   3. A lead on a sample listing (is_sample = true) never celebrates.
 *   4. notify throwing does NOT propagate (failure-soft) — AND, per the
 *      implementation, the claim has ALREADY been consumed by the time
 *      notify runs (the UPDATE commits before notify is called), so a
 *      subsequent call does not re-fire.
 *
 * Style mirrors src/lib/threads.test.ts and the recovered suite: raw-SQL
 * seeding, rnd()-suffixed identifiers for isolation under parallel files,
 * and cascade-cleanup of only our own seeded user rows.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import { db, users } from '@reeltor/db';

// Capture notifyFirstLead without sending real email. first-lead.ts imports
// the explicit `@reeltor/pipeline/notify` subpath, so mock that exact module.
// `vi.hoisted` makes the mock fn available inside the hoisted vi.mock factory.
const { notifyFirstLeadMock } = vi.hoisted(() => ({
  notifyFirstLeadMock: vi.fn(async (_opts: any) => {
    /* noop */
  }),
}));
vi.mock('@reeltor/storage-notify/notify', async () => {
  const actual =
    await vi.importActual<typeof import('@reeltor/storage-notify/notify')>(
      '@reeltor/storage-notify/notify',
    );
  return { ...actual, notifyFirstLead: notifyFirstLeadMock };
});

// Imported AFTER the mock is registered so it binds the mocked notify.
import { maybeCelebrateFirstLead } from './first-lead';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

// Track every user we seed so afterEach removes only OUR rows. We avoid a
// blanket `db.delete(users)` because vitest runs test files in the same fork
// and other files seed/assert against the same tables.
const seededUserIds: string[] = [];

async function seedUser(): Promise<{ userId: string; email: string }> {
  const email = `${rnd()}@test.local`;
  const rows = await db.execute<{ id: string }>(sql`
    INSERT INTO users (email)
    VALUES (${email})
    RETURNING id
  `);
  const userId = rows[0]?.id;
  if (!userId) throw new Error('seed user failed');
  seededUserIds.push(userId);
  return { userId, email };
}

/** Seed a listing for the user. `sample=true` flips the is_sample guard. */
async function seedListing(userId: string, sample = false): Promise<string> {
  const rows = await db.execute<{ id: string }>(sql`
    INSERT INTO listings (user_id, slug, status, address_full, is_sample)
    VALUES (${userId}, ${`listing-${rnd()}`}, ${'active'}, ${'123 Test St'}, ${sample})
    RETURNING id
  `);
  const id = rows[0]?.id;
  if (!id) throw new Error('seed listing failed');
  return id;
}

async function celebratedAt(userId: string): Promise<Date | null> {
  const [row] = await db
    .select({ at: users.firstLeadCelebratedAt })
    .from(users)
    .where(eq(users.id, userId));
  return row?.at ?? null;
}

describe('maybeCelebrateFirstLead — once-per-user celebration gate', () => {
  beforeEach(() => {
    notifyFirstLeadMock.mockReset();
    notifyFirstLeadMock.mockImplementation(async () => {
      /* noop */
    });
  });

  afterEach(async () => {
    if (seededUserIds.length === 0) return;
    await db.delete(users).where(inArray(users.id, seededUserIds));
    seededUserIds.length = 0;
  });

  it('first call claims the slot and fires notify once; second call is a no-op', async () => {
    const { userId, email } = await seedUser();
    expect(await celebratedAt(userId)).toBeNull();

    await maybeCelebrateFirstLead({
      userId,
      listingId: null,
      buyerName: 'Buyer A',
      locale: 'en',
    });

    const t1 = await celebratedAt(userId);
    expect(t1).not.toBeNull();
    expect(notifyFirstLeadMock).toHaveBeenCalledTimes(1);
    const call = notifyFirstLeadMock.mock.calls[0]?.[0] as {
      to: string;
      buyerName: string;
      locale?: string | null;
    };
    expect(call.to).toBe(email);
    expect(call.buyerName).toBe('Buyer A');
    expect(call.locale).toBe('en');

    // Second call: the claim was already consumed, so it must not re-fire
    // and must not bump the timestamp.
    await maybeCelebrateFirstLead({
      userId,
      listingId: null,
      buyerName: 'Buyer B',
      locale: 'en',
    });

    const t2 = await celebratedAt(userId);
    expect(t2?.getTime()).toBe(t1?.getTime());
    expect(notifyFirstLeadMock).toHaveBeenCalledTimes(1);
  });

  it('leaves the words for a buyer without a name to the email', async () => {
    const { userId } = await seedUser();
    await maybeCelebrateFirstLead({
      userId,
      listingId: null,
      buyerName: null,
      locale: 'en',
    });
    expect(notifyFirstLeadMock).toHaveBeenCalledTimes(1);
    const call = notifyFirstLeadMock.mock.calls[0]?.[0] as { buyerName: string | null };
    expect(call.buyerName).toBeNull();
  });

  it('two back-to-back calls fire notify exactly once (single-winner claim)', async () => {
    const { userId } = await seedUser();

    await Promise.all([
      maybeCelebrateFirstLead({
        userId,
        listingId: null,
        buyerName: 'Racer One',
        locale: 'en',
      }),
      maybeCelebrateFirstLead({
        userId,
        listingId: null,
        buyerName: 'Racer Two',
        locale: 'en',
      }),
    ]);

    expect(await celebratedAt(userId)).not.toBeNull();
    // The UPDATE … WHERE first_lead_celebrated_at IS NULL claim is the
    // single-winner gate: only one caller flips NULL → now() and fires.
    expect(notifyFirstLeadMock).toHaveBeenCalledTimes(1);
  });

  it('does not celebrate when the lead comes from a sample listing', async () => {
    const { userId } = await seedUser();
    const sampleListingId = await seedListing(userId, true);

    await maybeCelebrateFirstLead({
      userId,
      listingId: sampleListingId,
      buyerName: 'Sample Buyer',
      locale: 'en',
    });

    // Sample guard returns before the claim — no fire, no timestamp.
    expect(await celebratedAt(userId)).toBeNull();
    expect(notifyFirstLeadMock).not.toHaveBeenCalled();
  });

  it('DOES celebrate when the lead comes from a real (non-sample) listing', async () => {
    const { userId } = await seedUser();
    const realListingId = await seedListing(userId, false);

    await maybeCelebrateFirstLead({
      userId,
      listingId: realListingId,
      buyerName: 'Real Buyer',
      locale: 'en',
    });

    expect(await celebratedAt(userId)).not.toBeNull();
    expect(notifyFirstLeadMock).toHaveBeenCalledTimes(1);
  });

  it('is failure-soft: notify throwing does not propagate, and the claim is already consumed', async () => {
    const { userId } = await seedUser();
    notifyFirstLeadMock.mockRejectedValueOnce(new Error('resend exploded'));

    // Must resolve, not reject — the gate swallows notify failures.
    await expect(
      maybeCelebrateFirstLead({
        userId,
        listingId: null,
        buyerName: 'Boom Buyer',
        locale: 'en',
      }),
    ).resolves.toBeUndefined();
    expect(notifyFirstLeadMock).toHaveBeenCalledTimes(1);

    // The UPDATE commits BEFORE notify runs, so the claim is consumed even
    // though the email failed. A subsequent call finds the slot already
    // taken and does NOT retry the notify — the celebration is lost.
    const after = await celebratedAt(userId);
    expect(after).not.toBeNull();

    await maybeCelebrateFirstLead({
      userId,
      listingId: null,
      buyerName: 'Retry Buyer',
      locale: 'en',
    });
    expect(notifyFirstLeadMock).toHaveBeenCalledTimes(1);
  });
});

import { beforeEach, describe, it, expect, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  agentProfile,
  availabilityWindows,
  conversations,
  db,
  jobOutbox,
  listings,
  users,
  viewings,
} from '@reeltor/db';

// Mock outbound side effects only — keep @reeltor/scheduling REAL so
// computeOpenSlots + requestViewing exercise the real DB/availability logic
// (slot validation is the whole point of the new tests).
vi.mock('@reeltor/storage-notify/notify', () => ({
  viewingLink: () => 'http://localhost/app/inbox',
}));

// Regression tripwire: public booking must not construct an ephemeral Redis
// publisher. Keep a harmless mock so a future reintroduction is observable.
const publishedMessages: string[] = [];
const redisConstructorOpts: Array<Record<string, unknown> | undefined> = [];
vi.mock('ioredis', () => ({
  default: class {
    constructor(_url?: string, opts?: Record<string, unknown>) {
      redisConstructorOpts.push(opts);
    }
    publish(_channel: string, message: string) {
      publishedMessages.push(message);
      return Promise.resolve(0);
    }
    disconnect() {}
    quit() {
      return Promise.resolve('OK');
    }
    on() {}
  },
}));

// Keep the REAL rate limiter, but record every key and let a test opt into
// denying a specific dimension (per-IP vs per-agent). clientIpFromHeaders is
// stubbed to a stable value so the per-IP key is deterministic.
let denyKeyPrefix: string | null = null;
const rateLimitKeys: string[] = [];
vi.mock('@/lib/rate-limit', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/rate-limit')>();
  return {
    ...actual,
    clientIpFromHeaders: () => '203.0.113.99',
    // Deterministic allow/deny for unit tests — do not hit real Redis
    // (SEC-06 fail-closed would 429 every viewing-book key when Redis is down).
    checkRateLimit: async (key: string, limit: number, windowS: number) => {
      rateLimitKeys.push(key);
      if (denyKeyPrefix && key.startsWith(denyKeyPrefix)) {
        return { allowed: false, count: limit + 1, retryAfter: windowS };
      }
      return { allowed: true, count: 1, retryAfter: windowS };
    },
  };
});

import { POST } from './route';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedListing(opts?: {
  accepts?: boolean;
  locale?: string;
  isSample?: boolean;
  isDemo?: boolean;
}): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local`, locale: opts?.locale ?? null })
    .returning();
  if (!u) throw new Error('user seed failed');
  await db.insert(agentProfile).values({
    userId: u.id,
    slug: `agent-${rnd()}`,
    displayName: 'Test Agent',
    timezone: 'UTC',
    languages: ['en'],
  });
  // Open every weekday 9:00–18:00 so slots always exist when the suite runs.
  for (let weekday = 0; weekday < 7; weekday++) {
    await db.insert(availabilityWindows).values({
      userId: u.id,
      weekday,
      startMinute: 9 * 60,
      endMinute: 18 * 60,
    });
  }
  const [l] = await db
    .insert(listings)
    .values({
      userId: u.id,
      slug: `listing-${rnd()}`,
      status: 'active',
      isPublished: true,
      addressFull: '123 Main St',
      acceptsViewings: opts?.accepts ?? true,
      isSample: opts?.isSample ?? false,
      isDemo: opts?.isDemo ?? false,
    })
    .returning();
  if (!l) throw new Error('listing seed failed');
  return l.id;
}

function call(listingId: string, body: Record<string, unknown>) {
  return POST(
    new Request('http://x', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: listingId }) } as never,
  );
}

beforeEach(async () => {
  denyKeyPrefix = null;
  rateLimitKeys.length = 0;
  publishedMessages.length = 0;
  redisConstructorOpts.length = 0;
  await db.delete(jobOutbox);
  await db.delete(viewings);
  await db.delete(availabilityWindows);
  await db.delete(listings);
  await db.delete(agentProfile);
});

describe('POST /api/listings/:id/viewings', () => {
  it('404s a non-UUID listing id before body or booking work', async () => {
    const res = await call('not-a-uuid', {
      name: 'A',
      whatsapp: '+5491150000000',
      startAt: '2026-06-08T17:00:00Z',
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      ok: false,
      error: 'bookings_unavailable',
    });
  });

  it('400s on an invalid phone', async () => {
    const listingId = await seedListing();
    const res = await call(listingId, {
      name: 'A',
      whatsapp: 'nope',
      startAt: '2026-06-08T17:00:00Z',
    });
    expect(res.status).toBe(400);
  });

  it('429s when the per-IP rate limit is exceeded', async () => {
    denyKeyPrefix = 'viewing-book:';
    const listingId = await seedListing();
    const res = await call(listingId, {
      name: 'A',
      whatsapp: '+5491150000000',
      startAt: '2026-06-08T17:00:00Z',
    });
    expect(res.status).toBe(429);
  });

  it('403s when Turnstile is configured but no token is supplied', async () => {
    // Enable Turnstile by setting the secret; an empty token short-circuits
    // verifyTurnstile to false WITHOUT any Cloudflare fetch (so the test is
    // hermetic). The gate must reject before any booking work.
    const listingId = await seedListing();
    const prev = process.env.TURNSTILE_SECRET_KEY;
    process.env.TURNSTILE_SECRET_KEY = 'test-secret';
    const prevProvider = process.env.CAPTCHA_PROVIDER;
    process.env.CAPTCHA_PROVIDER = 'turnstile';
    try {
      const res = await call(listingId, {
        name: 'Ana',
        whatsapp: '+5491150000000',
        startAt: new Date(Date.now() + 3 * 24 * 3600_000).toISOString(),
        // no turnstileToken
      });
      expect(res.status).toBe(403);
      const body = (await res.json()) as { error?: string };
      expect(body.error).toBe('captcha');
      // Nothing booked — the gate runs before requestViewing.
      const rows = await db.select().from(viewings);
      expect(rows).toHaveLength(0);
    } finally {
      if (prevProvider === undefined) delete process.env.CAPTCHA_PROVIDER;
      else process.env.CAPTCHA_PROVIDER = prevProvider;
      if (prev === undefined) delete process.env.TURNSTILE_SECRET_KEY;
      else process.env.TURNSTILE_SECRET_KEY = prev;
    }
  });

  it('rejects a startAt that is not one of the agent open slots (409)', async () => {
    const listingId = await seedListing();
    // 03:00 UTC is well outside the 09:00–18:00 windows → never an open slot.
    const offHours = new Date(Date.now() + 3 * 24 * 3600_000);
    offHours.setUTCHours(3, 0, 0, 0);
    const res = await call(listingId, {
      name: 'Ana',
      whatsapp: '+5491150000000',
      startAt: offHours.toISOString(),
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toBe('slot_unavailable');
    // Nothing should have been booked.
    const rows = await db.select().from(viewings);
    expect(rows).toHaveLength(0);
  });

  it('books a viewing when startAt matches a real open slot', async () => {
    const listingId = await seedListing();
    const [listing] = await db
      .select({ userId: listings.userId })
      .from(listings)
      .where(eq(listings.id, listingId))
      .limit(1);
    const { computeOpenSlots } = await import('@reeltor/scheduling');
    const slots = await computeOpenSlots(listing!.userId);
    expect(slots.length).toBeGreaterThan(0);

    const res = await call(listingId, {
      name: 'Ana',
      whatsapp: '+5491150000000',
      startAt: slots[0]!.startUtc.toISOString(),
      locale: 'pt-BR',
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok?: boolean;
      viewingId?: string;
      startAtIso?: string;
      endAtIso?: string;
      heldUntilIso?: string;
    };
    expect(body.ok).toBe(true);
    expect(body.viewingId).toBeTruthy();
    expect(body.startAtIso).toBe(slots[0]!.startUtc.toISOString());
    expect(body.endAtIso).toBe(slots[0]!.endUtc.toISOString());
    expect(body.heldUntilIso).toBeTruthy();
    // The per-agent ceiling key must have been checked.
    expect(rateLimitKeys.some((k) => k.startsWith('viewing-book-agent:'))).toBe(
      true,
    );
    // The notices of the visit are written in the page's language.
    const [thread] = await db
      .select({ buyerLocale: conversations.buyerLocale })
      .from(conversations)
      .where(eq(conversations.userId, listing!.userId));
    expect(thread!.buyerLocale).toBe('pt');
  });

  // M8: a single buyer can flood an agent's calendar by holding many distinct
  // open slots — each pending hold removes that slot from computeOpenSlots for
  // the whole hold window. Cap the buyer's concurrent future pending holds; past
  // the cap, reject with 429 too_many_holds and book nothing further.
  it('rejects further holds once the per-buyer concurrent-hold cap is reached', async () => {
    const listingId = await seedListing();
    const [listing] = await db
      .select({ userId: listings.userId })
      .from(listings)
      .where(eq(listings.id, listingId))
      .limit(1);
    const { computeOpenSlots } = await import('@reeltor/scheduling');
    const slots = await computeOpenSlots(listing!.userId);
    expect(slots.length).toBeGreaterThan(5); // need several distinct open slots

    const buyer = '+5491150009999';
    let okCount = 0;
    let rejected = false;
    // Try to grab 6 distinct slots with the same buyer number. The cap must
    // stop the buyer well before 6 and surface a 429.
    for (let i = 0; i < 6; i++) {
      const res = await call(listingId, {
        name: 'Flood',
        whatsapp: buyer,
        startAt: slots[i]!.startUtc.toISOString(),
      });
      if (res.status === 200) okCount++;
      else if (res.status === 429) {
        const body = (await res.json()) as { error?: string };
        if (body.error === 'too_many_holds') rejected = true;
      }
    }
    expect(rejected).toBe(true);
    // The buyer landed at most a small cap's worth of holds, not all 6.
    expect(okCount).toBeLessThan(6);
    const rows = await db.select().from(viewings);
    expect(rows.length).toBe(okCount);
  });

  it('429s when the per-AGENT ceiling is exceeded (independent of IP)', async () => {
    const listingId = await seedListing();
    denyKeyPrefix = 'viewing-book-agent:';
    const res = await call(listingId, {
      name: 'Ana',
      whatsapp: '+5491150000000',
      startAt: new Date(Date.now() + 3 * 24 * 3600_000).toISOString(),
    });
    expect(res.status).toBe(429);
    // The agent ceiling gates before any booking.
    const rows = await db.select().from(viewings);
    expect(rows).toHaveLength(0);
  });

  it('404s when the listing does not accept viewings', async () => {
    const listingId = await seedListing({ accepts: false });
    const res = await call(listingId, {
      name: 'Ana',
      whatsapp: '+5491150000000',
      startAt: new Date(Date.now() + 3 * 24 * 3600_000).toISOString(),
    });
    expect(res.status).toBe(404);
  });

  // L35: a sample listing (onboarding seed, is_sample=true) is `active` and may
  // have acceptsViewings=true, but it's a demo — public buyers must never book
  // a viewing against it. Reject like any other non-bookable listing (404), and
  // book NOTHING.
  it('404s for a sample listing even when it is active and accepts viewings', async () => {
    const listingId = await seedListing({ isSample: true });
    const res = await call(listingId, {
      name: 'Ana',
      whatsapp: '+5491150000000',
      startAt: new Date(Date.now() + 3 * 24 * 3600_000).toISOString(),
    });
    expect(res.status).toBe(404);
    const rows = await db.select().from(viewings);
    expect(rows).toHaveLength(0);
  });

  // F-027: isDemo showcase listings must never accept public bookings even if
  // acceptsViewings=true (book page already uses isPubliclyServeable).
  it('404s for an isDemo listing even when it is active and accepts viewings', async () => {
    const listingId = await seedListing({ isDemo: true });
    const res = await call(listingId, {
      name: 'Ana',
      whatsapp: '+5491150000000',
      startAt: new Date(Date.now() + 3 * 24 * 3600_000).toISOString(),
    });
    expect(res.status).toBe(404);
    const rows = await db.select().from(viewings);
    expect(rows).toHaveLength(0);
  });

  // i18n: the agent_new_request ping is agent-facing, so the durable intent
  // must carry the agent locale consumed by wa-runner.
  it('persists the agent locale on the new-request notification intent', async () => {
    const listingId = await seedListing({ locale: 'es-AR' });
    const [listing] = await db
      .select({ userId: listings.userId })
      .from(listings)
      .where(eq(listings.id, listingId))
      .limit(1);
    const { computeOpenSlots } = await import('@reeltor/scheduling');
    const slots = await computeOpenSlots(listing!.userId);
    const res = await call(listingId, {
      name: 'Ana',
      whatsapp: '+5491150000000',
      startAt: slots[0]!.startUtc.toISOString(),
    });
    expect(res.status).toBe(200);
    const rows = await db
      .select({ payload: jobOutbox.payload })
      .from(jobOutbox)
      .where(eq(jobOutbox.topic, 'viewing-notification'));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toMatchObject({
      notification: expect.objectContaining({
        kind: 'agent_new_request',
        locale: 'es-AR',
      }),
    });
  });

  it('does not open an ephemeral Redis publisher for a committed booking', async () => {
    const listingId = await seedListing();
    const [listing] = await db
      .select({ userId: listings.userId })
      .from(listings)
      .where(eq(listings.id, listingId))
      .limit(1);
    const { computeOpenSlots } = await import('@reeltor/scheduling');
    const slots = await computeOpenSlots(listing!.userId);
    const res = await call(listingId, {
      name: 'Ana',
      whatsapp: '+5491150000000',
      startAt: slots[0]!.startUtc.toISOString(),
    });
    expect(res.status).toBe(200);
    expect(redisConstructorOpts).toHaveLength(0);
    expect(publishedMessages).toHaveLength(0);
  });

  it('commits the agent email into the same durable intent as WhatsApp', async () => {
    const listingId = await seedListing();
    const [listing] = await db
      .select({ userId: listings.userId })
      .from(listings)
      .where(eq(listings.id, listingId))
      .limit(1);
    const { computeOpenSlots } = await import('@reeltor/scheduling');
    const slots = await computeOpenSlots(listing!.userId);
    const res = await call(listingId, {
      name: 'Ana',
      whatsapp: '+5491150000000',
      startAt: slots[0]!.startUtc.toISOString(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok?: boolean;
      viewingId?: string;
      startAtIso?: string;
      endAtIso?: string;
      heldUntilIso?: string;
    };
    expect(body.ok).toBe(true);
    expect(body.viewingId).toBeTruthy();
    expect(body.startAtIso).toBe(slots[0]!.startUtc.toISOString());
    expect(body.endAtIso).toBe(slots[0]!.endUtc.toISOString());
    expect(body.heldUntilIso).toBeTruthy();
    expect(await db.select().from(viewings)).toHaveLength(1);
    const intents = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.topic, 'viewing-notification'));
    expect(intents).toHaveLength(1);
    expect(intents[0]!.status).toBe('pending');
    expect(intents[0]!.payload).toMatchObject({
      email: {
        to: expect.stringContaining('@'),
        buyerName: 'Ana',
        inboxHref: 'http://localhost/app/inbox',
      },
      emailDelivery: {
        state: 'pending',
        idempotencyKey: `viewing-request_${body.viewingId}`,
      },
    });
  });
});

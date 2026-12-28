import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  agentProfile,
  conversations,
  db,
  leads,
  listings,
  messages,
  organizations,
  orgMembers,
  users,
} from '@reeltor/db';

const notifyLeadArrivedMock = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
const maybeCelebrateFirstLeadMock = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('@reeltor/storage-notify/notify', () => ({
  notifyLeadArrived: notifyLeadArrivedMock,
}));

vi.mock('@/lib/first-lead', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/first-lead')>();
  return {
    ...actual,
    maybeCelebrateFirstLead: maybeCelebrateFirstLeadMock,
  };
});

let denyKeyPrefix: string | null = null;
const rateLimitKeys: string[] = [];
vi.mock('@/lib/rate-limit', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/rate-limit')>();
  return {
    ...actual,
    clientIpFromHeaders: () => '203.0.113.42',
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
  isPublished?: boolean;
  isSample?: boolean;
  isDemo?: boolean;
  market?: 'AR' | 'BR' | 'US' | 'UAE';
  locale?: string;
}): Promise<{ listingId: string; userId: string }> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local`, locale: opts?.locale ?? 'en' })
    .returning();
  if (!u) throw new Error('user seed failed');
  await db.insert(agentProfile).values({
    userId: u.id,
    slug: `agent-${rnd()}`,
    displayName: 'Test Agent',
    timezone: 'UTC',
    market: opts?.market ?? 'AR',
    languages: ['en'],
  });
  const [l] = await db
    .insert(listings)
    .values({
      userId: u.id,
      slug: `listing-${rnd()}`,
      status: 'active',
      isPublished: opts?.isPublished ?? true,
      addressFull: '123 Main St',
      addressPublicPart: 'Palermo Loft',
      acceptsViewings: opts?.accepts ?? true,
      isSample: opts?.isSample ?? false,
      isDemo: opts?.isDemo ?? false,
      market: opts?.market ?? 'AR',
    })
    .returning();
  if (!l) throw new Error('listing seed failed');
  return { listingId: l.id, userId: u.id };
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
  notifyLeadArrivedMock.mockClear();
  maybeCelebrateFirstLeadMock.mockClear();
  await db.delete(messages);
  await db.delete(leads);
  await db.delete(conversations);
  await db.delete(listings);
  await db.delete(orgMembers);
  await db.delete(organizations);
  await db.delete(agentProfile);
});

describe('POST /api/listings/:id/viewing-request', () => {
  it('404s a non-UUID listing id', async () => {
    const res = await call('bad-id', {
      name: 'Ana',
      phone: '+5491155555555',
      preferredTime: 'Tomorrow at 15:00',
    });
    expect(res.status).toBe(404);
  });

  it('keeps an address the agent hid out of the thread the AI reads', async () => {
    const { listingId } = await seedListing();
    await db
      .update(listings)
      .set({
        neighborhood: 'Recoleta',
        fieldVisibility: { addressPublicPart: 'private' },
      })
      .where(eq(listings.id, listingId));
    const res = await call(listingId, {
      name: 'Ana',
      phone: '+5491155555555',
      preferredTime: 'Tomorrow at 15:00',
    });
    expect(res.status).toBe(200);
    const [message] = await db.select().from(messages);
    expect(message!.bodyText).toContain('Recoleta');
    expect(message!.bodyText).not.toContain('Palermo Loft');
  });

  it('silently 200s and creates nothing when honeypot hp is filled', async () => {
    const { listingId } = await seedListing();
    const res = await call(listingId, {
      name: 'Bot',
      phone: '+5491155555555',
      preferredTime: 'Tomorrow 10am',
      hp: 'https://spam.example',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await db.select().from(conversations)).toHaveLength(0);
    expect(notifyLeadArrivedMock).not.toHaveBeenCalled();
  });

  it('429s when per-IP or per-agent rate limit is exceeded', async () => {
    const { listingId } = await seedListing();
    denyKeyPrefix = 'viewing-request:';
    const ipRes = await call(listingId, {
      name: 'Ana',
      phone: '+5491155555555',
      preferredTime: 'Friday morning',
    });
    expect(ipRes.status).toBe(429);

    denyKeyPrefix = 'viewing-request-agent:';
    const agentRes = await call(listingId, {
      name: 'Ana',
      phone: '+5491155555555',
      preferredTime: 'Friday morning',
    });
    expect(agentRes.status).toBe(429);
  });

  it('403s when CAPTCHA is required and missing', async () => {
    const { listingId } = await seedListing();
    const prev = process.env.TURNSTILE_SECRET_KEY;
    process.env.TURNSTILE_SECRET_KEY = 'secret-for-test';
    const prevProvider = process.env.CAPTCHA_PROVIDER;
    process.env.CAPTCHA_PROVIDER = 'turnstile';
    try {
      const res = await call(listingId, {
        name: 'Ana',
        phone: '+5491155555555',
        preferredTime: 'Saturday afternoon',
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ ok: false, error: 'captcha' });
    } finally {
      if (prevProvider === undefined) delete process.env.CAPTCHA_PROVIDER;
      else process.env.CAPTCHA_PROVIDER = prevProvider;
      if (prev === undefined) delete process.env.TURNSTILE_SECRET_KEY;
      else process.env.TURNSTILE_SECRET_KEY = prev;
    }
  });

  it('404s for non-serveable or sample/demo listings', async () => {
    const { listingId: sampleId } = await seedListing({ isSample: true });
    expect(
      (
        await call(sampleId, {
          name: 'Ana',
          phone: '+5491155555555',
          preferredTime: 'Anytime',
        })
      ).status,
    ).toBe(404);

    const { listingId: demoId } = await seedListing({ isDemo: true });
    expect(
      (
        await call(demoId, {
          name: 'Ana',
          phone: '+5491155555555',
          preferredTime: 'Anytime',
        })
      ).status,
    ).toBe(404);
  });

  it('400s on invalid phone number', async () => {
    const { listingId } = await seedListing();
    const res = await call(listingId, {
      name: 'Ana',
      phone: 'not-a-phone',
      preferredTime: 'Monday morning',
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: 'invalid_phone' });
  });

  it('creates conversation, inbound message, lead, and notifies agent', async () => {
    const { listingId, userId } = await seedListing({
      market: 'AR',
      locale: 'es-AR',
    });
    const res = await call(listingId, {
      name: 'Ana',
      phone: '11 5555-5555',
      preferredTime: 'Jueves por la tarde',
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok?: boolean; conversationId?: string };
    expect(body.ok).toBe(true);
    expect(body.conversationId).toBeTruthy();

    const [conv] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, body.conversationId!));
    expect(conv).toMatchObject({
      userId,
      listingId,
      buyerName: 'Ana',
      buyerJid: '5491155555555@s.whatsapp.net',
      pendingContact: false,
    });

    const msgs = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, body.conversationId!));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.direction).toBe('in');
    expect(msgs[0]!.bodyText).toContain('Jueves por la tarde');

    const leadRows = await db
      .select()
      .from(leads)
      .where(eq(leads.conversationId, body.conversationId!));
    expect(leadRows).toHaveLength(1);

    expect(notifyLeadArrivedMock).toHaveBeenCalledWith(
      expect.objectContaining({
        buyerName: 'Ana',
        agentLocale: 'es-AR',
        bodyPreview: expect.stringContaining('Jueves por la tarde'),
      }),
    );
    expect(maybeCelebrateFirstLeadMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId,
        listingId,
        buyerName: 'Ana',
      }),
    );
  });

  it("keeps the page's language on a thread that has none", async () => {
    const { listingId } = await seedListing({ market: 'AR', locale: 'es-AR' });
    const ask = async (locale: string) => {
      const res = await call(listingId, {
        name: 'Ana',
        phone: '11 5555-5555',
        preferredTime: 'Thursday',
        locale,
      });
      expect(res.status).toBe(200);
      return (await db.select().from(conversations)).map((c) => c.buyerLocale);
    };
    expect(await ask('en')).toEqual(['en']);
    expect(await ask('pt-BR')).toEqual(['en']);
  });

  it('takes a request from a buyer a teammate holds, for that teammate', async () => {
    const [owner] = await db
      .insert(users)
      .values({ email: `${rnd()}@test.local`, locale: 'en' })
      .returning();
    const [otherAgent] = await db
      .insert(users)
      .values({ email: `${rnd()}@test.local`, locale: 'en' })
      .returning();
    const [org] = await db
      .insert(organizations)
      .values({ name: 'Team Org', slug: `team-${rnd()}`, ownerUserId: owner!.id })
      .returning();
    await db.insert(agentProfile).values([
      {
        userId: owner!.id,
        slug: `agent-${rnd()}`,
        displayName: 'Owner Agent',
        timezone: 'UTC',
        market: 'AR',
        languages: ['en'],
      },
      {
        userId: otherAgent!.id,
        slug: `agent-${rnd()}`,
        displayName: 'Other Agent',
        timezone: 'UTC',
        market: 'AR',
        languages: ['en'],
      },
    ]);
    await db.insert(orgMembers).values([
      { orgId: org!.id, userId: owner!.id, role: 'manager' },
      { orgId: org!.id, userId: otherAgent!.id, role: 'agent' },
    ]);
    const [listing] = await db
      .insert(listings)
      .values({
        userId: owner!.id,
        orgId: org!.id,
        slug: `listing-${rnd()}`,
        status: 'active',
        isPublished: true,
        addressFull: '123 Main St',
        acceptsViewings: true,
        isSample: false,
        isDemo: false,
        market: 'AR',
      })
      .returning();

    await db.insert(conversations).values({
      userId: otherAgent!.id,
      orgId: org!.id,
      buyerJid: '5491155555555@s.whatsapp.net',
      buyerName: 'Ana',
      mode: 'auto',
    });

    const res = await call(listing!.id, {
      name: 'Ana',
      phone: '+5491155555555',
      preferredTime: 'Tomorrow 4pm',
    });
    expect(res.status).toBe(200);
    const threads = await db
      .select({ userId: conversations.userId })
      .from(conversations)
      .where(eq(conversations.orgId, org!.id));
    expect(threads).toEqual([{ userId: otherAgent!.id }]);
    const people = await db
      .select({ userId: leads.userId })
      .from(leads)
      .where(eq(leads.orgId, org!.id));
    expect(people).toEqual([{ userId: otherAgent!.id }]);
  });

  it("writes the request in the agent's language", async () => {
    const { listingId } = await seedListing({ locale: 'es-AR' });
    const res = await call(listingId, {
      name: 'Ana',
      phone: '+5491155555555',
      preferredTime: 'sábado a la mañana',
    });
    expect(res.status).toBe(200);
    const [msg] = await db.select().from(messages);
    expect(msg!.bodyText).toBe(
      'Pedido de visita (Palermo Loft), horario preferido: sábado a la mañana',
    );
  });
});

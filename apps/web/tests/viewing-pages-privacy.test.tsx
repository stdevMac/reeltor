import type React from 'react';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { agentProfile, db, listings, users, viewings } from '@reeltor/db';

vi.mock('next-intl/server', () => ({
  setRequestLocale: vi.fn(),
  getTranslations: async () => (key: string) => key,
}));
vi.mock('@reeltor/storage-notify/r2', () => ({
  publicDownload: vi.fn(async (key: string) => `https://cdn.test/${key}`),
}));

import BookPage from '../src/app/[locale]/p/[slug]/book/page';
import { BookingForm } from '../src/app/[locale]/p/[slug]/book/BookingForm';
import ManageViewingPage from '../src/app/[locale]/vi/[token]/page';
import { ManageViewing } from '../src/app/[locale]/vi/[token]/ManageViewing';

const TOKEN = 'c'.repeat(32);

async function clear() {
  await db.delete(viewings);
  await db.delete(listings);
  await db.delete(agentProfile);
  await db.delete(users);
}
beforeEach(clear);
afterAll(clear);

async function seed(over: Partial<typeof listings.$inferInsert> = {}) {
  const [u] = await db
    .insert(users)
    .values({ email: `${Math.random().toString(36).slice(2)}@test.local` })
    .returning();
  await db.insert(agentProfile).values({
    userId: u!.id,
    slug: `agent-${Math.random().toString(36).slice(2)}`,
    displayName: 'Ana',
    market: 'BR',
    timezone: 'America/Argentina/Buenos_Aires',
  });
  const [l] = await db
    .insert(listings)
    .values({
      userId: u!.id,
      slug: 'loft',
      publicSlug: 'loft-public',
      status: 'active',
      isPublished: true,
      acceptsViewings: true,
      addressFull: 'Secret 123',
      addressPublicPart: 'Hidden Street',
      neighborhood: 'Hidden Barrio',
      priceCents: 123_456_00,
      currency: 'USD',
      ...over,
    })
    .returning();
  return { userId: u!.id, listing: l! };
}

function find(node: React.ReactNode, type: unknown): Record<string, unknown> | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = find(child, type);
      if (hit) return hit;
    }
    return null;
  }
  const el = node as React.ReactElement<{ children?: React.ReactNode }>;
  if (el.type === type) return el.props as Record<string, unknown>;
  return find(el.props?.children, type);
}

function visibleText(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(visibleText).join(' ');
  if (!node || typeof node !== 'object') return '';
  const props = (node as React.ReactElement<Record<string, unknown>>).props ?? {};
  return [props.name, props.alt, visibleText(props.children as React.ReactNode)].join(' ');
}

describe('/p/[slug]/book', () => {
  it('hides the fields the agent hid on the listing page', async () => {
    await seed({
      fieldVisibility: {
        addressPublicPart: false,
        neighborhood: false,
        priceCents: false,
      } as never,
    });
    const tree = await BookPage({
      params: Promise.resolve({ locale: 'en', slug: 'loft-public' }),
    });
    const text = visibleText(tree);
    expect(text).toContain('Ana');
    expect(text).not.toContain('Hidden');
    expect(text).not.toContain('123,456');
    const props = JSON.stringify(find(tree, BookingForm));
    expect(props).not.toContain('Hidden');
    expect(props).not.toContain('123,456');
    // No listing market: local phone numbers parse with the agent's.
    expect(find(tree, BookingForm)!.market).toBe('BR');
  });
});

describe('/vi/[token]', () => {
  async function manage(
    over: Partial<typeof listings.$inferInsert>,
    startAt: Date,
    status: 'pending' | 'confirmed' = 'confirmed',
  ) {
    const { userId, listing } = await seed(over);
    await db.insert(viewings).values({
      userId,
      listingId: listing.id,
      buyerJid: '5491155555555@s.whatsapp.net',
      startAt,
      endAt: new Date(startAt.getTime() + 30 * 60_000),
      status,
      source: 'public_page',
      buyerToken: TOKEN,
    });
    const tree = await ManageViewingPage({
      params: Promise.resolve({ locale: 'en', token: TOKEN }),
    });
    return find(tree, ManageViewing)!;
  }
  const soon = new Date(Date.now() + 48 * 3_600_000);

  it('offers rescheduling only while the booking page can open', async () => {
    expect((await manage({}, soon)).rescheduleHref).toBe('/en/p/loft-public/book');
    await clear();
    expect((await manage({ status: 'sold' }, soon)).rescheduleHref).toBeNull();
    await clear();
    expect((await manage({ acceptsViewings: false }, soon)).rescheduleHref).toBeNull();
  });

  it('shows a hidden address only once the visit is confirmed', async () => {
    const hidden = {
      fieldVisibility: { addressPublicPart: 'private' as const },
    };
    const pending = await manage(hidden, soon, 'pending');
    expect(JSON.stringify(pending)).not.toContain('Hidden Street');
    expect(pending.listingLabel).toBe('Hidden Barrio');
    await clear();
    const confirmed = await manage(hidden, soon);
    expect(confirmed.listingLabel).toBe('Hidden Street');
  });

  it('names the time zone and marks a started viewing as past', async () => {
    const props = await manage({}, new Date(Date.now() - 3_600_000));
    expect(props.past).toBe(true);
    expect(props.whenText).toContain('Buenos Aires (GMT-3)');
  });
});

import { beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { conversations, db, listings, messages, users } from '@reeltor/db';
import {
  deleteDemoThreads,
  listConversationsForAgent,
  maybeSeedDemoThread,
} from './threads';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}
async function seedAgent(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('seed failed');
  return u.id;
}
async function countDemo(userId: string): Promise<number> {
  const rows = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.userId, userId), eq(conversations.isDemo, true)));
  return rows.length;
}

describe('maybeSeedDemoThread', () => {
  beforeEach(async () => {
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(listings);
    await db.delete(users);
  });

  async function seedSample(userId: string): Promise<string> {
    const [listing] = await db
      .insert(listings)
      .values({
        userId,
        slug: `sample-${rnd()}`,
        publicSlug: `sample-public-${rnd()}`,
        status: 'active',
        isSample: true,
        addressFull: '123 Demo Street',
        propertyType: 'apartment',
      })
      .returning();
    if (!listing) throw new Error('sample seed failed');
    return listing.id;
  }

  it('seeds exactly one demo thread with canned messages for a zero-thread user', async () => {
    const userId = await seedAgent();
    await maybeSeedDemoThread(userId, 'es-AR');
    expect(await countDemo(userId)).toBe(1);
    const rows = await listConversationsForAgent(userId);
    expect(rows.length).toBe(1);
    expect(rows[0]!.isDemo).toBe(true);
  });

  it('is idempotent — a second call creates no duplicate', async () => {
    const userId = await seedAgent();
    await maybeSeedDemoThread(userId, 'es-AR');
    await maybeSeedDemoThread(userId, 'es-AR');
    expect(await countDemo(userId)).toBe(1);
  });

  it('does not create duplicate demos under concurrent calls', async () => {
    const userId = await seedAgent();
    await Promise.all([
      maybeSeedDemoThread(userId, 'es-AR'),
      maybeSeedDemoThread(userId, 'es-AR'),
    ]);
    expect(await countDemo(userId)).toBe(1);
  });

  it('links a newly seeded demo thread to the current user sample listing', async () => {
    const userId = await seedAgent();
    const sampleId = await seedSample(userId);

    await maybeSeedDemoThread(userId, 'es-AR');

    const [demo] = await db
      .select()
      .from(conversations)
      .where(and(eq(conversations.userId, userId), eq(conversations.isDemo, true)));
    expect(demo?.listingId).toBe(sampleId);
  });

  it('lazily repairs an existing detached demo and remains idempotent', async () => {
    const userId = await seedAgent();
    await maybeSeedDemoThread(userId, 'es-AR');
    const sampleId = await seedSample(userId);

    await maybeSeedDemoThread(userId, 'es-AR');
    await maybeSeedDemoThread(userId, 'es-AR');

    const demos = await db
      .select()
      .from(conversations)
      .where(and(eq(conversations.userId, userId), eq(conversations.isDemo, true)));
    expect(demos).toHaveLength(1);
    expect(demos[0]?.listingId).toBe(sampleId);
  });

  it('does not seed when the user already has a real (non-demo) thread', async () => {
    const userId = await seedAgent();
    await db.insert(conversations).values({
      userId,
      buyerJid: '5491100000003@s.whatsapp.net',
      channel: 'whatsapp',
      pendingContact: false,
      mode: 'auto',
      lastMessageAt: new Date(),
    });
    await maybeSeedDemoThread(userId, 'es-AR');
    expect(await countDemo(userId)).toBe(0);
  });

  it('deleteDemoThreads removes the demo thread', async () => {
    const userId = await seedAgent();
    await maybeSeedDemoThread(userId, 'es-AR');
    await deleteDemoThreads(userId);
    expect(await countDemo(userId)).toBe(0);
  });
});

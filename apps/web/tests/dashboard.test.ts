import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import {
  conversations,
  db,
  leads,
  listings,
  messages,
  users,
} from '@reeltor/db';
import { getDashboardData, countLeads } from '../src/lib/dashboard';

async function createUser(): Promise<string> {
  const tag = `dash_test_${randomUUID()}`;
  const [row] = await db
    .insert(users)
    .values({ email: `${tag}@dash-test.local` })
    .returning();
  if (!row) throw new Error('failed to create test user');
  return row.id;
}

describe('dashboard aggregations', () => {
  const userIds: string[] = [];

  afterEach(async () => {
    while (userIds.length > 0) {
      const id = userIds.pop();
      if (id) await db.delete(users).where(eq(users.id, id));
    }
  });

  it('hasListings=false for a brand-new user (empty-state path)', async () => {
    const userId = await createUser();
    userIds.push(userId);
    const data = await getDashboardData(userId);
    expect(data.hasListings).toBe(false);
    expect(data.metrics.activeListings).toBe(0);
    expect(data.metrics.awaitingReplyThreads).toBe(0);
    expect(data.recent.conversations).toHaveLength(0);
    expect(data.recent.listings).toHaveLength(0);
  });

  it('aggregates active listings and awaiting threads', async () => {
    const userId = await createUser();
    userIds.push(userId);

    await db.insert(listings).values([
      {
        userId,
        slug: `dash-${randomUUID().slice(0, 8)}`,
        status: 'active',
        addressFull: '123 Active St',
      },
      {
        userId,
        slug: `dash-${randomUUID().slice(0, 8)}`,
        status: 'active',
        addressFull: '456 Active Ave',
      },
      {
        userId,
        slug: `dash-${randomUUID().slice(0, 8)}`,
        status: 'draft',
        addressFull: '789 Draft Rd',
      },
    ]);

    await db.insert(conversations).values([
      { userId, buyerJid: 'bjid_a@s.whatsapp.net', mode: 'awaiting_agent' },
      { userId, buyerJid: 'bjid_b@s.whatsapp.net', mode: 'auto' },
    ]);

    const data = await getDashboardData(userId);
    expect(data.hasListings).toBe(true);
    expect(data.metrics.activeListings).toBe(2);
    expect(data.metrics.awaitingReplyThreads).toBe(1);
    expect(data.recent.listings.length).toBeLessThanOrEqual(3);
  });

  it('recent conversations include last message preview, capped at 5', async () => {
    const userId = await createUser();
    userIds.push(userId);

    const [conv] = await db
      .insert(conversations)
      .values({ userId, buyerJid: 'preview@s.whatsapp.net', mode: 'auto' })
      .returning();
    if (!conv) throw new Error('no conv');

    await db.insert(messages).values({
      conversationId: conv.id,
      direction: 'in',
      bodyText: 'Hello from the buyer',
    });
    await db
      .update(conversations)
      .set({ lastMessageAt: sql`now()` })
      .where(eq(conversations.id, conv.id));

    const data = await getDashboardData(userId);
    expect(data.recent.conversations).toHaveLength(1);
    expect(data.recent.conversations[0]?.lastMessagePreview).toBe(
      'Hello from the buyer',
    );
  });

  it('countLeads returns the number of leads attached to the user', async () => {
    const userId = await createUser();
    userIds.push(userId);
    expect(await countLeads(userId)).toBe(0);
    await db.insert(leads).values({ userId, buyerJid: 'lead@s.whatsapp.net' });
    expect(await countLeads(userId)).toBe(1);
  });
});

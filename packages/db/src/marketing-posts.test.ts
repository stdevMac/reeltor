import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { db } from './client';
import { users, marketingPosts, marketingPostAssets } from './schema';
import {
  listMarketingPostPackagesForAgent,
  claimDueMarketingReminderPosts,
  listDueMarketingReminderPosts,
  markMarketingReminderSent,
  releaseMarketingReminderClaim,
} from './marketing-posts';

async function seedUser() {
  const [u] = await db
    .insert(users)
    .values({ email: `${Math.random().toString(36).slice(2)}@test.local` })
    .returning();
  return u!;
}

describe('marketing post package queries', () => {
  it('returns posts with their generated assets newest-first', async () => {
    const u = await seedUser();
    const olderId = randomUUID();
    await db.insert(marketingPosts).values({
      id: olderId,
      userId: u.id,
      template: 'brand_card',
      status: 'ready',
      caption: 'Older post',
      hashtags: [],
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    const [post] = await db
      .insert(marketingPosts)
      .values({
        userId: u.id,
        id: randomUUID(),
        template: 'just_listed',
        status: 'ready',
        caption: 'Just listed',
        hashtags: ['#homes'],
        createdAt: new Date('2026-01-02T00:00:00.000Z'),
      })
      .returning();
    await db.insert(marketingPostAssets).values([
      {
        postId: post!.id,
        aspect: '1x1',
        r2Key: `users/${u.id}/marketing/${post!.id}/1x1.png`,
        width: 1080,
        height: 1080,
      },
      {
        postId: post!.id,
        aspect: '9x16',
        r2Key: `users/${u.id}/marketing/${post!.id}/9x16.png`,
        width: 1080,
        height: 1920,
      },
    ]);

    const rows = await listMarketingPostPackagesForAgent(u.id);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.id).toBe(post!.id);
    expect(rows[1]!.id).toBe(olderId);
    expect(rows[0]!.assets.map((a) => a.aspect).sort()).toEqual([
      '1x1',
      '9x16',
    ]);
  });

  it('returns only scheduled reminder candidates whose reminder was not sent', async () => {
    const u = await seedUser();
    const dueAt = new Date(Date.now() - 60_000);
    await db.insert(marketingPosts).values([
      {
        id: randomUUID(),
        userId: u.id,
        template: 'just_listed',
        status: 'scheduled',
        scheduledAt: dueAt,
        caption: 'Due',
        hashtags: [],
      },
      {
        id: randomUUID(),
        userId: u.id,
        template: 'just_listed',
        status: 'ready',
        scheduledAt: dueAt,
        caption: 'Ready',
        hashtags: [],
      },
      {
        id: randomUUID(),
        userId: u.id,
        template: 'just_listed',
        status: 'scheduled',
        scheduledAt: dueAt,
        reminderSentAt: new Date(),
        caption: 'Sent',
        hashtags: [],
      },
    ]);

    const rows = await listDueMarketingReminderPosts({ now: new Date() });
    expect(rows.filter((r) => r.userId === u.id)).toHaveLength(1);
  });

  it('claims due reminders atomically so a second sweep sees none', async () => {
    const u = await seedUser();
    const dueAt = new Date(Date.now() - 60_000);
    await db.insert(marketingPosts).values({
      id: randomUUID(),
      userId: u.id,
      template: 'just_listed',
      status: 'scheduled',
      scheduledAt: dueAt,
      caption: 'Due once',
      hashtags: [],
    });

    const now = new Date();
    const firstClaim = await claimDueMarketingReminderPosts({ now });
    const secondClaim = await claimDueMarketingReminderPosts({ now });

    expect(firstClaim.filter((r) => r.userId === u.id)).toHaveLength(1);
    expect(firstClaim.find((r) => r.userId === u.id)?.reminderClaimToken).toEqual(
      expect.any(String),
    );
    expect(secondClaim.filter((r) => r.userId === u.id)).toHaveLength(0);
    const dueAfterClaim = await listDueMarketingReminderPosts({ now });
    expect(dueAfterClaim.filter((r) => r.userId === u.id)).toHaveLength(0);
  });

  it('releases a failed reminder claim so a later sweep can retry it', async () => {
    const u = await seedUser();
    const dueAt = new Date(Date.now() - 60_000);
    const [post] = await db
      .insert(marketingPosts)
      .values({
        id: randomUUID(),
        userId: u.id,
        template: 'just_listed',
        status: 'scheduled',
        scheduledAt: dueAt,
        caption: 'Retry me',
        hashtags: [],
      })
      .returning();
    if (!post) throw new Error('post seed failed');

    const [claim] = (
      await claimDueMarketingReminderPosts({
        now: new Date(),
        claimToken: 'claim-a',
      })
    ).filter((row) => row.id === post.id);
    expect(claim?.reminderClaimToken).toBe('claim-a');

    await releaseMarketingReminderClaim(post.id, 'claim-a');

    const [retry] = (
      await claimDueMarketingReminderPosts({
        now: new Date(),
        claimToken: 'claim-b',
      })
    ).filter((row) => row.id === post.id);
    expect(retry?.reminderClaimToken).toBe('claim-b');
  });

  it('does not retry a reminder after the matching claim is marked sent', async () => {
    const u = await seedUser();
    const dueAt = new Date(Date.now() - 60_000);
    const [post] = await db
      .insert(marketingPosts)
      .values({
        id: randomUUID(),
        userId: u.id,
        template: 'just_listed',
        status: 'scheduled',
        scheduledAt: dueAt,
        caption: 'Send once',
        hashtags: [],
      })
      .returning();
    if (!post) throw new Error('post seed failed');

    const [claim] = (
      await claimDueMarketingReminderPosts({
        now: new Date(),
        claimToken: 'claim-a',
      })
    ).filter((row) => row.id === post.id);
    expect(claim?.reminderClaimToken).toBe('claim-a');

    await markMarketingReminderSent(post.id, new Date(), 'claim-a');

    const retry = (
      await claimDueMarketingReminderPosts({
        now: new Date(),
        claimToken: 'claim-b',
      })
    ).filter((row) => row.id === post.id);
    expect(retry).toHaveLength(0);
  });
});

import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/client';
import { agentProfile, users } from '../src/schema';
import {
  getPortalFeedSettings,
  listRecentPortalFeedPulls,
  recordPortalFeedPull,
  setPortalFeedEnabled,
} from '../src/portal-feed';

const rnd = () => Math.random().toString(36).slice(2, 10);

async function seedAgent(): Promise<{ userId: string; slug: string }> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('seed user failed');
  const slug = `agent-${rnd()}`;
  await db
    .insert(agentProfile)
    .values({ userId: u.id, slug, displayName: 'Ana Lopez' });
  return { userId: u.id, slug };
}

describe('portal feed settings', () => {
  let agent: { userId: string; slug: string };
  beforeEach(async () => {
    agent = await seedAgent();
  });

  it('is OFF for a brand new agent', async () => {
    const settings = await getPortalFeedSettings(agent.slug);
    expect(settings).toMatchObject({ userId: agent.userId, enabled: false });
  });

  it('turns on and back off', async () => {
    await setPortalFeedEnabled(agent.userId, true);
    expect((await getPortalFeedSettings(agent.slug))?.enabled).toBe(true);
    await setPortalFeedEnabled(agent.userId, false);
    expect((await getPortalFeedSettings(agent.slug))?.enabled).toBe(false);
  });

  it('returns null for an unknown slug', async () => {
    expect(await getPortalFeedSettings(`nobody-${rnd()}`)).toBeNull();
  });
});

describe('recordPortalFeedPull', () => {
  let agent: { userId: string; slug: string };
  beforeEach(async () => {
    agent = await seedAgent();
  });

  it('collapses repeated pulls in the same minute into one row', async () => {
    const at = new Date('2026-07-24T10:15:30Z');
    await recordPortalFeedPull({
      userId: agent.userId, portalId: 'bayut', listingCount: 3,
      rejectedCount: 1, statusCode: 200, userAgent: 'BayutBot/1.0', at,
    });
    await recordPortalFeedPull({
      userId: agent.userId, portalId: 'bayut', listingCount: 4,
      rejectedCount: 0, statusCode: 200, userAgent: 'BayutBot/1.0',
      at: new Date('2026-07-24T10:15:59Z'),
    });
    const rows = await listRecentPortalFeedPulls(agent.userId, 10);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      portalId: 'bayut', pullCount: 2, listingCount: 4, rejectedCount: 0,
    });
  });

  it('keeps a different minute and a different portal apart', async () => {
    await recordPortalFeedPull({
      userId: agent.userId, portalId: 'bayut', listingCount: 1,
      rejectedCount: 0, statusCode: 200, userAgent: null,
      at: new Date('2026-07-24T10:15:30Z'),
    });
    await recordPortalFeedPull({
      userId: agent.userId, portalId: 'bayut', listingCount: 1,
      rejectedCount: 0, statusCode: 200, userAgent: null,
      at: new Date('2026-07-24T10:16:01Z'),
    });
    await recordPortalFeedPull({
      userId: agent.userId, portalId: 'reeltor', listingCount: 1,
      rejectedCount: 0, statusCode: 200, userAgent: null,
      at: new Date('2026-07-24T10:15:30Z'),
    });
    expect(await listRecentPortalFeedPulls(agent.userId, 10)).toHaveLength(3);
  });
});

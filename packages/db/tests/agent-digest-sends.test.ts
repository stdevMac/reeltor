import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/client';
import { agentDigestSends, conversations, users } from '../src/schema';

async function seedUser(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ email: `${Math.random().toString(36).slice(2)}@test.local` })
    .returning();
  if (!u) throw new Error('seed failed');
  return u.id;
}

describe('agent_digest_sends', () => {
  beforeEach(async () => {
    await db.delete(agentDigestSends);
    await db.delete(conversations);
    await db.delete(users);
  });

  it('claims a (user, kind, period) slot exactly once', async () => {
    const userId = await seedUser();
    const claim = () =>
      db
        .insert(agentDigestSends)
        .values({ userId, kind: 'weekly', periodKey: '2026-07-20' })
        .onConflictDoNothing({
          target: [agentDigestSends.userId, agentDigestSends.kind, agentDigestSends.periodKey],
        })
        .returning({ id: agentDigestSends.id });
    expect(await claim()).toHaveLength(1);
    expect(await claim()).toHaveLength(0);
  });

  it('lets a different period claim its own slot', async () => {
    const userId = await seedUser();
    await db.insert(agentDigestSends).values({ userId, kind: 'weekly', periodKey: '2026-07-20' });
    const rows = await db
      .insert(agentDigestSends)
      .values({ userId, kind: 'weekly', periodKey: '2026-07-27' })
      .returning({ id: agentDigestSends.id });
    expect(rows).toHaveLength(1);
  });

  it('defaults the escalation re-ping counter to 0 on existing threads', async () => {
    const userId = await seedUser();
    const [c] = await db
      .insert(conversations)
      .values({ userId, buyerJid: '5491100000000@s.whatsapp.net' })
      .returning();
    expect(c?.escalationPingCount).toBe(0);
    expect(c?.escalationLastPingAt).toBeNull();
  });
});

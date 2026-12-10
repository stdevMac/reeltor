import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '../src/client';
import { users, videos, whatsappSessions } from '../src/schema';
import { queryFailedVideos, queryStuckVideos, queryWhatsappHealth } from '../src/admin-ops';

async function seedUser(): Promise<string> {
  const [u] = await db.insert(users).values({ email: `${Math.random().toString(36).slice(2)}@test.local` }).returning();
  if (!u) throw new Error('seed failed');
  return u.id;
}

describe('admin-ops queries', () => {
  beforeEach(async () => {
    await db.delete(videos);
    await db.delete(whatsappSessions);
    await db.delete(users);
  });

  it('lists failed videos newest-first', async () => {
    const id = await seedUser();
    await db.insert(videos).values({ userId: id, inputType: 'upload', status: 'failed', error: 'boom' });
    const rows = await queryFailedVideos(10);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe('failed');
    expect(rows[0]!.error).toBe('boom');
  });

  it('lists stuck videos older than the cutoff', async () => {
    const id = await seedUser();
    const old = new Date(Date.now() - 60 * 60 * 1000); // 1h ago
    await db.insert(videos).values({ userId: id, inputType: 'upload', status: 'processing', createdAt: old });
    const rows = await queryStuckVideos(15);
    expect(rows).toHaveLength(1);
  });

  it('lists disconnected whatsapp sessions', async () => {
    const id = await seedUser();
    await db.insert(whatsappSessions).values({ userId: id, lastDisconnectReason: 'logged_out' });
    const rows = await queryWhatsappHealth();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.lastDisconnectReason).toBe('logged_out');
  });
});

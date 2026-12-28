import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import {
  agentProfile,
  db,
  loadWhatsappPairing,
  markWaConnected,
  markWaDisconnected,
  users,
  whatsappSessions,
} from '@reeltor/db';
import { resolvePrimaryAgentUserId } from '@/lib/primary-agent';

const currentUser = vi.hoisted(() => ({ id: '' }));
vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => ({ id: currentUser.id }),
  UnauthenticatedError: class extends Error {},
}));
vi.mock('@/lib/org-context', () => ({
  assertNotViewer: async () => ({ user: { id: currentUser.id } }),
  ViewerReadOnlyError: class extends Error {},
  ForbiddenError: class extends Error {},
}));
vi.mock('@/lib/rate-limit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/rate-limit')>()),
  checkRateLimit: async () => ({ allowed: true, retryAfter: 0 }),
}));
vi.mock('@/lib/wa-control', () => ({
  waPublisher: { publishCommand: vi.fn(), publishEvent: vi.fn() },
}));

const publishedInbound = vi.hoisted(() => vi.fn(async () => 1));
vi.mock('@/lib/wa-inbound-redis', () => ({
  waInboundPublisher: () => ({ publishInbound: publishedInbound }),
  waInboundBacklog: () => ({ push: vi.fn(async () => {}) }),
}));

const created: string[] = [];
async function seedAgent(createdAt: Date): Promise<{ id: string; slug: string }> {
  const slug = `wa-${randomUUID().slice(0, 8)}`;
  const [u] = await db
    .insert(users)
    .values({ email: `${slug}@test.local` })
    .returning();
  await db
    .insert(agentProfile)
    .values({ userId: u!.id, slug, displayName: 'Agent', createdAt });
  created.push(u!.id);
  return { id: u!.id, slug };
}

beforeEach(() => {
  vi.stubEnv('WA_TRANSPORT', 'meta-cloud');
  vi.stubEnv('WA_META_ACCESS_TOKEN', 'test-token');
  vi.stubEnv('WA_META_DISPLAY_PHONE_NUMBER', '+5491155550000');
  vi.stubEnv('WA_META_PHONE_NUMBER_ID', `pn-${randomUUID()}`);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const id of created.splice(0)) await db.delete(users).where(eq(users.id, id));
});

describe('shared channel ownership', () => {
  it('answers 409 when a teammate connects a number already in use', async () => {
    const { POST } = await import('./route');
    const connect = () =>
      POST(
        new Request('http://localhost/api/whatsapp/connect', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        }),
      );
    const first = await seedAgent(new Date());
    const second = await seedAgent(new Date());

    currentUser.id = first.id;
    expect((await connect()).status).toBe(200);
    expect((await connect()).status).toBe(200);

    currentUser.id = second.id;
    const res = await connect();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'number_in_use' });
    const rows = await db
      .select()
      .from(whatsappSessions)
      .where(eq(whatsappSessions.userId, second.id));
    expect(rows).toHaveLength(0);
  });

  it('routes shared inbound to PRIMARY_AGENT, else the oldest profile', async () => {
    const newer = await seedAgent(new Date('2000-02-01T00:00:00Z'));
    const older = await seedAgent(new Date('2000-01-01T00:00:00Z'));
    vi.stubEnv('PRIMARY_AGENT', '');
    expect(await resolvePrimaryAgentUserId()).toBe(older.id);
    vi.stubEnv('PRIMARY_AGENT', newer.slug);
    expect(await resolvePrimaryAgentUserId()).toBe(newer.id);
  });

  it('ignores an unknown Evolution instance when several agents exist', async () => {
    await seedAgent(new Date());
    await seedAgent(new Date());
    vi.stubEnv('EVOLUTION_API_KEY', 'evo-key');
    publishedInbound.mockClear();
    const { POST } = await import('../evolution/webhook/route');
    const res = await POST(
      new Request('http://localhost/api/whatsapp/evolution/webhook', {
        method: 'POST',
        headers: { 'content-type': 'application/json', apikey: 'evo-key' },
        body: JSON.stringify({
          event: 'messages.upsert',
          instance: 'someone-elses-instance',
          data: {
            key: { id: 'm1', remoteJid: '5491122223333@s.whatsapp.net', fromMe: false },
            message: { conversation: 'hola' },
            messageTimestamp: 1700000000,
          },
        }),
      }),
    );
    expect(res.status).toBe(200);
    expect(publishedInbound).not.toHaveBeenCalled();
  });

  it('Evolution: Connect alone never makes a phone look linked', async () => {
    const { POST } = await import('./route');
    const connect = async () => {
      const res = await POST(
        new Request('http://localhost/api/whatsapp/connect', { method: 'POST', body: '{}' }),
      );
      expect(res.status).toBe(200);
      return (await loadWhatsappPairing(currentUser.id)).usable;
    };
    const agent = await seedAgent(new Date());
    currentUser.id = agent.id;
    // They used a Meta number before.
    await connect();
    vi.stubEnv('WA_TRANSPORT', 'evolution');
    vi.stubEnv('EVOLUTION_API_URL', 'http://evolution.test');
    vi.stubEnv('EVOLUTION_API_KEY', 'k');
    expect(await connect()).toBe(false);

    await markWaConnected(agent.id, '5491122223333@s.whatsapp.net', 'evolution');
    // Asking again does not unlink it, nor revive one that was logged out.
    expect(await connect()).toBe(true);
    await markWaDisconnected(agent.id, 'logged_out');
    expect(await connect()).toBe(false);
  });
});

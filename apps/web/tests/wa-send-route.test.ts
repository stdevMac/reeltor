/**
 * Integration tests for POST /api/whatsapp/send.
 *
 * TK-7: the auto->taken_over flip must be a conditional SQL CASE so a
 *       concurrent runner setMode write is never clobbered.
 * IS-4: the route must gate on a live wa-runner heartbeat (503 runner_offline
 *       when absent/stale) and must NEVER spend a credit (manual replies free).
 *
 * Real local Postgres (reeltor_test) + real local Redis. Mocks ensure-user
 * and rate-limit so each test controls the seeded user and never 429s.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import IORedis from 'ioredis';
import { and, eq } from 'drizzle-orm';
import {
  agentProfile,
  conversations,
  createOrganization,
  db,
  jobOutbox,
  leads,
  messages,
  orgMembers,
  users,
  whatsappSessions,
  type User,
} from '@reeltor/db';

let currentUser: User | null = null;
function setCurrentUser(u: User | null): void {
  currentUser = u;
}

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => {
    if (!currentUser) throw new Error('test: ensureUser called with no user');
    return currentUser;
  },
  UnauthenticatedError: class UnauthenticatedError extends Error {},
}));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async () => ({ allowed: true, retryAfter: 0 }),
}));

const checkUploadedObjectSizeMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/upload-object-size', () => ({
  checkUploadedObjectSize: checkUploadedObjectSizeMock,
}));

import {
  POST,
  __setBeforeManualIntentForTests,
} from '../src/app/api/whatsapp/send/route';

const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
const WA_HEARTBEAT_KEY = 'reeltor:wa-runner:heartbeat';

vi.stubEnv('WA_TRANSPORT', 'evolution');
vi.stubEnv('EVOLUTION_API_URL', 'http://evolution.test');
vi.stubEnv('EVOLUTION_API_KEY', 'k');

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedAgentPairedConversation(mode: string): Promise<{
  user: User;
  conversationId: string;
  buyerJid: string;
}> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('seed user failed');
  await db.insert(agentProfile).values({
    userId: u.id,
    slug: `agent-${rnd()}`,
    displayName: 'Test Agent',
    personalWhatsappE164: '+5491155555555',
    languages: ['es-AR'],
  });
  await db.insert(whatsappSessions).values({
    userId: u.id,
    workJid: `${rnd().slice(0, 8)}@s.whatsapp.net`,
    lastConnectedAt: new Date(),
  });
  const buyerJid = `5491${rnd().slice(0, 8)}@s.whatsapp.net`;
  const [conv] = await db
    .insert(conversations)
    .values({
      userId: u.id,
      buyerJid,
      mode: mode as 'auto',
      lastMessageAt: new Date(Date.now() - 60_000),
    })
    .returning();
  if (!conv) throw new Error('seed conversation failed');
  return { user: u, conversationId: conv.id, buyerJid };
}

function makeRequest(body: unknown): Request {
  return new Request('http://localhost/api/whatsapp/send', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function setHeartbeat(redis: IORedis, ageMs: number): Promise<void> {
  const iso = new Date(Date.now() - ageMs).toISOString();
  await redis.set(WA_HEARTBEAT_KEY, iso, 'EX', 120);
}

async function clearHeartbeat(redis: IORedis): Promise<void> {
  await redis.del(WA_HEARTBEAT_KEY);
}

async function clearAll(): Promise<void> {
  await db.delete(jobOutbox);
  await db.delete(messages);
  await db.delete(leads);
  await db.delete(conversations);
  await db.delete(whatsappSessions);
  await db.delete(agentProfile);
  await db.delete(users);
}

describe('POST /api/whatsapp/send', () => {
  let redis: IORedis;

  beforeAll(async () => {
    redis = new IORedis(REDIS_URL, { maxRetriesPerRequest: 1 });
    await redis.ping();
  });

  beforeEach(async () => {
    vi.stubEnv('WA_TRANSPORT', 'evolution');
    await clearAll();
    setCurrentUser(null);
    await setHeartbeat(redis, 1_000); // fresh runner by default
    __setBeforeManualIntentForTests(null);
    vi.restoreAllMocks();
    checkUploadedObjectSizeMock.mockReset();
    checkUploadedObjectSizeMock.mockResolvedValue({ ok: true, sizeBytes: 1 });
  });

  afterAll(async () => {
    await clearAll();
    await redis.quit();
  });

  it('TK-7: does not overwrite taken_over mode when conversation is already taken_over', async () => {
    const seed = await seedAgentPairedConversation('taken_over');
    setCurrentUser(seed.user);
    const res = await POST(
      makeRequest({ conversationId: seed.conversationId, text: 'hola' }),
    );
    expect(res.status).toBe(200);
    const [row] = await db
      .select({ mode: conversations.mode })
      .from(conversations)
      .where(eq(conversations.id, seed.conversationId));
    expect(row?.mode).toBe('taken_over');
  });

  it('TK-7: transitions auto->taken_over on send', async () => {
    const seed = await seedAgentPairedConversation('auto');
    setCurrentUser(seed.user);
    const res = await POST(
      makeRequest({ conversationId: seed.conversationId, text: 'hola' }),
    );
    expect(res.status).toBe(200);
    const [row] = await db
      .select({ mode: conversations.mode })
      .from(conversations)
      .where(eq(conversations.id, seed.conversationId));
    expect(row?.mode).toBe('taken_over');
  });

  it('TK-7: transitions awaiting_agent->taken_over on send', async () => {
    const seed = await seedAgentPairedConversation('awaiting_agent');
    setCurrentUser(seed.user);
    const res = await POST(
      makeRequest({ conversationId: seed.conversationId, text: 'hola' }),
    );
    expect(res.status).toBe(200);
    const [row] = await db
      .select({ mode: conversations.mode })
      .from(conversations)
      .where(eq(conversations.id, seed.conversationId));
    expect(row?.mode).toBe('taken_over');
  });

  it('TK-7: does not alter paused mode on send', async () => {
    const seed = await seedAgentPairedConversation('paused');
    setCurrentUser(seed.user);
    const res = await POST(
      makeRequest({ conversationId: seed.conversationId, text: 'hola' }),
    );
    expect(res.status).toBe(200);
    const [row] = await db
      .select({ mode: conversations.mode })
      .from(conversations)
      .where(eq(conversations.id, seed.conversationId));
    expect(row?.mode).toBe('paused');
  });

  it('IS-4: returns 503 runner_offline when the heartbeat key is absent', async () => {
    const seed = await seedAgentPairedConversation('auto');
    await clearHeartbeat(redis);
    setCurrentUser(seed.user);
    const res = await POST(
      makeRequest({ conversationId: seed.conversationId, text: 'hola' }),
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'runner_offline' });

    // No outbound row inserted, mode unchanged.
    const msgs = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, seed.conversationId));
    expect(msgs).toHaveLength(0);
    const [row] = await db
      .select({ mode: conversations.mode })
      .from(conversations)
      .where(eq(conversations.id, seed.conversationId));
    expect(row?.mode).toBe('auto');
  });

  it('IS-4: returns 503 runner_offline when the heartbeat is stale (> 45s)', async () => {
    const seed = await seedAgentPairedConversation('auto');
    await setHeartbeat(redis, 60_000);
    setCurrentUser(seed.user);
    const res = await POST(
      makeRequest({ conversationId: seed.conversationId, text: 'hola' }),
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'runner_offline' });
  });

  it('IS-4: inserts the outbound row + flips mode only when the runner is live', async () => {
    const seed = await seedAgentPairedConversation('auto');
    await setHeartbeat(redis, 1_000);
    setCurrentUser(seed.user);
    const res = await POST(
      makeRequest({ conversationId: seed.conversationId, text: 'hola' }),
    );
    expect(res.status).toBe(200);
    // The manual reply flips an 'auto' conversation to 'taken_over', so the
    // route reports aiPaused:true (the compose bar surfaces the "AI paused" notice).
    expect(await res.json()).toMatchObject({
      ok: true,
      queued: true,
      aiPaused: true,
      channel: 'whatsapp',
    });
    const msgs = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, seed.conversationId));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.direction).toBe('out');
    expect(msgs[0]?.aiMeta).toMatchObject({
      source: 'manual_agent',
      deliveryState: 'reserved',
    });
    const [row] = await db
      .select({ mode: conversations.mode })
      .from(conversations)
      .where(eq(conversations.id, seed.conversationId));
    expect(row?.mode).toBe('taken_over');
  });

  it('media: rejects a key not prefixed uploads/<user>/ with 400 invalid_media_key', async () => {
    const seed = await seedAgentPairedConversation('auto');
    setCurrentUser(seed.user);
    const res = await POST(
      makeRequest({
        conversationId: seed.conversationId,
        media: { kind: 'image', key: `uploads/someone-else/abc-photo.jpg` },
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_media_key' });
    // No outbound row inserted.
    const msgs = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, seed.conversationId));
    expect(msgs).toHaveLength(0);
  });

  it('media: rejects a path-traversal key containing ".." with 400 invalid_media_key', async () => {
    const seed = await seedAgentPairedConversation('auto');
    setCurrentUser(seed.user);
    const traversalKey = `uploads/${seed.user.id}/../../videos/x.mp4`;
    const res = await POST(
      makeRequest({
        conversationId: seed.conversationId,
        media: { kind: 'image', key: traversalKey },
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_media_key' });
    // No outbound row inserted.
    const msgs = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, seed.conversationId));
    expect(msgs).toHaveLength(0);
  });

  it('media: a valid key commits row + durable outbox payload atomically', async () => {
    const seed = await seedAgentPairedConversation('auto');
    setCurrentUser(seed.user);

    const key = `uploads/${seed.user.id}/abcd1234-abc-photo.jpg`;
    const res = await POST(
      makeRequest({
        conversationId: seed.conversationId,
        media: { kind: 'image', key, mimeType: 'image/jpeg' },
      }),
    );
    expect(res.status).toBe(200);

    const msgs = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, seed.conversationId));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.direction).toBe('out');
    expect(msgs[0]?.media).toMatchObject({ kind: 'image', r2Key: key });

    const [intent] = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.topic, 'wa-outbound'));
    expect(intent?.status).toBe('pending');
    expect(intent?.payload).toMatchObject({
      userId: seed.user.id,
      orgId: null,
      command: {
        kind: 'agent_reply',
        conversationId: seed.conversationId,
        media: { kind: 'image' },
      },
    });
  });

  it('commits a durable intent without depending on an in-request Redis publish', async () => {
    const seed = await seedAgentPairedConversation('auto');
    setCurrentUser(seed.user);
    const res = await POST(
      makeRequest({ conversationId: seed.conversationId, text: 'hola' }),
    );
    expect(res.status).toBe(200);
    const msgs = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, seed.conversationId));
    expect(msgs).toHaveLength(1);
    const intents = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.topic, 'wa-outbound'));
    expect(intents).toHaveLength(1);
  });

  it('demotion-before-intent returns 403 with no message or publish intent', async () => {
    const seed = await seedAgentPairedConversation('auto');
    const [owner] = await db
      .insert(users)
      .values({ email: `${rnd()}@test.local` })
      .returning();
    const { org } = await createOrganization({
      ownerUserId: owner!.id,
      name: `Send fence ${rnd()}`,
    });
    await db.insert(orgMembers).values({
      orgId: org.id,
      userId: seed.user.id,
      role: 'agent',
      status: 'active',
    });
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(eq(users.id, seed.user.id));
    await db
      .update(conversations)
      .set({ orgId: org.id })
      .where(eq(conversations.id, seed.conversationId));
    setCurrentUser(seed.user);

    let reached!: () => void;
    let release!: () => void;
    const reachedBarrier = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const releaseBarrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    __setBeforeManualIntentForTests(async () => {
      reached();
      await releaseBarrier;
    });
    const request = POST(
      makeRequest({ conversationId: seed.conversationId, text: 'blocked' }),
    );
    await reachedBarrier;
    await db
      .update(conversations)
      .set({ userId: owner!.id })
      .where(eq(conversations.id, seed.conversationId));
    await db
      .update(orgMembers)
      .set({ role: 'viewer' })
      .where(
        and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, seed.user.id)),
      );
    release();

    const response = await request;
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'viewer_read_only' });
    expect(await db.select().from(messages)).toHaveLength(0);
    expect(await db.select().from(jobOutbox)).toHaveLength(0);
  });
});

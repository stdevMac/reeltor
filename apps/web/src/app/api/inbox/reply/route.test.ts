import { beforeEach, describe, expect, it, vi } from 'vitest';

const published: Array<{ channel: string; payload: string }> = [];
const insertedMessages: Array<Record<string, unknown>> = [];

vi.mock('ioredis', () => ({
  default: vi.fn().mockImplementation(function () {
    return {
    connect: vi.fn(async () => {}),
    publish: vi.fn(async (channel: string, payload: string) => {
      published.push({ channel, payload });
      return 1;
    }),
    get: vi.fn(async () => null),
    quit: vi.fn(async () => {}),
  };
  }),
}));

vi.mock('@/lib/ensure-user', () => ({
  UnauthenticatedError: class extends Error {},
  ensureUser: vi.fn(async () => ({ id: '11111111-1111-4111-8111-111111111111' })),
}));

vi.mock('@/lib/org-context', () => ({
  ViewerReadOnlyError: class extends Error {},
  assertNotViewer: vi.fn(async () => {}),
}));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, retryAfter: 0 })),
}));

vi.mock('@/env', () => ({
  env: { REDIS_URL: 'redis://localhost:6379' },
}));

vi.mock('@reeltor/storage-notify/r2', () => ({
  publicDownload: vi.fn(async (k: string) => `https://cdn.local/${k}`),
}));

const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const CONV_ID = '33333333-3333-4333-8333-333333333333';

const webConv = {
  id: CONV_ID,
  userId: '11111111-1111-4111-8111-111111111111',
  channel: 'web',
  buyerJid: `web:${SESSION_ID}`,
  listingId: null,
  mode: 'auto',
};

vi.mock('@reeltor/db', () => ({
  conversations: { id: 'id', channel: 'channel', buyerJid: 'buyer_jid', mode: 'mode' },
  messages: { id: 'id' },
  whatsappSessions: { userId: 'user_id' },
  actorRecordPredicate: vi.fn(() => true),
  lockWorkspaceTransition: vi.fn(async () => {}),
  resolveWorkspaceScope: vi.fn(async () => ({ kind: 'personal' })),
  insertOutbox: vi.fn(async () => {}),
  db: {
    select: vi.fn(() => ({
      from: () => ({
        where: () => ({
          limit: async () => [webConv],
        }),
      }),
    })),
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        select: () => ({
          from: () => ({
            where: async () => [webConv],
          }),
        }),
        insert: () => ({
          values: async (row: Record<string, unknown>) => {
            insertedMessages.push(row);
          },
        }),
        update: () => ({
          set: () => ({
            where: () => ({
              returning: async () => [{ mode: 'taken_over' }],
            }),
          }),
        }),
      }),
    ),
  },
}));

describe('POST /api/inbox/reply (2-way Web Chat)', () => {
  beforeEach(() => {
    published.length = 0;
    insertedMessages.length = 0;
  });

  it('persists outbound reply on web conversations and publishes to chat:web:<sessionId> without needing an external WA runner', async () => {
    const { POST } = await import('./route');
    const req = new Request('http://localhost/api/inbox/reply', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        conversationId: CONV_ID,
        text: 'Hola! Podemos coordinar la visita mañana a las 15hs.',
      }),
    });

    const res = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      ok: true,
      delivered: true,
      channel: 'web',
      aiPaused: true,
    });
    expect(insertedMessages).toHaveLength(1);
    expect(insertedMessages[0]).toMatchObject({
      conversationId: CONV_ID,
      direction: 'out',
      bodyText: 'Hola! Podemos coordinar la visita mañana a las 15hs.',
    });
    expect(published).toHaveLength(1);
    expect(published[0]!.channel).toBe(`chat:web:${SESSION_ID}`);
    expect(JSON.parse(published[0]!.payload)).toMatchObject({
      direction: 'out',
      bodyText: 'Hola! Podemos coordinar la visita mañana a las 15hs.',
      source: 'manual_agent',
    });
  });
});

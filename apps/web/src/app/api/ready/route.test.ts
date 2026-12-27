import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const redisStore = new Map<string, string>();
let pgHealthy = true;

vi.mock('ioredis', () => ({
  default: vi.fn().mockImplementation(function () {
    return {
    connect: vi.fn(async () => {}),
    get: vi.fn(async (key: string) => redisStore.get(key) ?? null),
    quit: vi.fn(async () => {}),
  };
  }),
}));

vi.mock('@reeltor/db', () => ({
  db: {
    execute: vi.fn(async () => {
      if (!pgHealthy) throw new Error('pg down');
      return [{ '?column?': 1 }];
    }),
    select: vi.fn(() => ({
      from: () => ({
        where: async () => [],
      }),
    })),
  },
  instanceSettings: {
    key: 'key',
    valueEncrypted: 'value_encrypted',
    isSecret: 'is_secret',
  },
  getSettings: vi.fn(async (keys: string[]) => {
    const out: Record<string, string | undefined> = {};
    for (const k of keys) out[k] = process.env[k];
    return out;
  }),
}));

describe('GET /api/ready', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    redisStore.clear();
    pgHealthy = true;
    process.env.REDIS_URL = 'redis://localhost:6379';
    delete process.env.WA_TRANSPORT;
    delete process.env.TELEGRAM_BOT_TOKEN;
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it('returns 200 OK when worker heartbeat is fresh and external messaging is disabled', async () => {
    redisStore.set(
      'reeltor:worker:heartbeat',
      JSON.stringify({ at: new Date().toISOString(), queues: {} }),
    );
    const { GET } = await import('./route');
    const res = await GET();
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.postgres.ok).toBe(true);
    expect(body.worker.alive).toBe(true);
    expect(body.messaging.enabled).toBe(false);
  });

  it('returns 503 when external messaging is enabled (Telegram/Meta) and messaging heartbeat is missing', async () => {
    process.env.TELEGRAM_BOT_TOKEN = '123:ABC';
    redisStore.set(
      'reeltor:worker:heartbeat',
      JSON.stringify({ at: new Date().toISOString(), queues: {} }),
    );
    const { GET } = await import('./route');
    const res = await GET();
    const body = await res.json();
    expect(res.status).toBe(503);
    expect(body.ok).toBe(false);
    expect(body.messaging.enabled).toBe(true);
    expect(body.messaging.alive).toBe(false);
  });

  it('returns 200 OK when external messaging is enabled and both worker + messaging heartbeats are fresh', async () => {
    process.env.WA_TRANSPORT = 'meta-cloud';
    const nowIso = new Date().toISOString();
    redisStore.set('reeltor:worker:heartbeat', JSON.stringify({ at: nowIso, queues: {} }));
    redisStore.set('reeltor:wa-runner:heartbeat', nowIso);

    const { GET } = await import('./route');
    const res = await GET();
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.messaging.enabled).toBe(true);
    expect(body.messaging.alive).toBe(true);
  });

  it('returns 503 when Postgres is unreachable', async () => {
    pgHealthy = false;
    redisStore.set(
      'reeltor:worker:heartbeat',
      JSON.stringify({ at: new Date().toISOString(), queues: {} }),
    );
    const { GET } = await import('./route');
    const res = await GET();
    const body = await res.json();
    expect(res.status).toBe(503);
    expect(body.ok).toBe(false);
    expect(body.postgres.ok).toBe(false);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const WORKER_KEY = 'reeltor:worker:heartbeat';
const WA_KEY = 'reeltor:wa-runner:heartbeat';

const stub = vi.hoisted(() => ({
  values: {} as Record<string, string | null>,
  throwOnGet: false,
  pgOk: true,
  dbSettings: {} as Record<string, string | undefined>,
}));

vi.mock('@reeltor/db', () => ({
  db: {
    execute: vi.fn(async () => {
      if (!stub.pgOk) throw new Error('postgres down');
      return { rows: [{ '?column?': 1 }] };
    }),
    delete: vi.fn(() => ({
      where: vi.fn(() => ({ returning: vi.fn(async () => []) })),
    })),
  },
  getSettings: vi.fn(async (keys: readonly string[]) => {
    const out: Record<string, string | undefined> = {};
    for (const k of keys) {
      out[k] = stub.dbSettings[k] ?? process.env[k];
    }
    return out;
  }),
  users: { email: 'email' },
}));

vi.mock('ioredis', () => {
  class FakeRedis {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    constructor(_url: string, _opts?: unknown) {}
    async connect(): Promise<void> {}
    async get(key: string): Promise<string | null> {
      if (stub.throwOnGet) throw new Error('redis down');
      return stub.values[key] ?? null;
    }
    async quit(): Promise<'OK'> {
      return 'OK';
    }
  }
  return { default: FakeRedis };
});

describe('GET /api/ready (background-service readiness)', () => {
  const originalEnv = {
    REDIS_URL: process.env.REDIS_URL,
    WA_TRANSPORT: process.env.WA_TRANSPORT,
    TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
    SETTINGS_LOCK_ENV: process.env.SETTINGS_LOCK_ENV,
  };

  beforeEach(() => {
    stub.values = {};
    stub.throwOnGet = false;
    stub.pgOk = true;
    stub.dbSettings = {};
    process.env.REDIS_URL = 'redis://localhost:6379';
    delete process.env.WA_TRANSPORT;
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.SETTINGS_LOCK_ENV;
  });

  afterEach(() => {
    for (const [key, val] of Object.entries(originalEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  it('returns ready when Postgres, Redis, and worker heartbeat are healthy and external messaging is disabled', async () => {
    const now = new Date().toISOString();
    stub.values[WORKER_KEY] = now;

    const { GET } = await import('../src/app/api/ready/route');
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      status: 'ready',
      postgres: { ok: true },
      redis: { ok: true },
      worker: { alive: true, lastHeartbeat: now },
      messaging: { enabled: false, alive: true, lastHeartbeat: null },
      waRunner: { alive: true, lastHeartbeat: null },
    });
  });

  it('returns ready when external messaging is enabled and both worker and messaging heartbeats are fresh', async () => {
    process.env.WA_TRANSPORT = 'meta-cloud';
    const now = new Date().toISOString();
    stub.values[WORKER_KEY] = now;
    stub.values[WA_KEY] = now;

    const { GET } = await import('../src/app/api/ready/route');
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      status: 'ready',
      postgres: { ok: true },
      redis: { ok: true },
      worker: { alive: true, lastHeartbeat: now },
      messaging: { enabled: true, alive: true, lastHeartbeat: now },
      waRunner: { alive: true, lastHeartbeat: now },
    });
  });

  it('returns ready when worker heartbeat is the JSON queue-liveness payload', async () => {
    const now = new Date().toISOString();
    stub.values[WORKER_KEY] = JSON.stringify({
      at: now,
      queues: { media: { oldestWaitingAgeMs: 1_200 } },
    });

    const { GET } = await import('../src/app/api/ready/route');
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.worker).toEqual({ alive: true, lastHeartbeat: now });
  });

  it('returns unready when enabled messaging heartbeat is missing or worker heartbeat is stale', async () => {
    process.env.WA_TRANSPORT = 'meta-cloud';
    const now = new Date().toISOString();
    const stale = new Date(Date.now() - 90_000).toISOString();
    stub.values[WORKER_KEY] = now;
    stub.values[WA_KEY] = null;

    const { GET } = await import('../src/app/api/ready/route');
    const missingWa = await GET();
    expect(missingWa.status).toBe(503);
    const missingBody = await missingWa.json();
    expect(missingBody.status).toBe('unready');
    expect(missingBody.messaging).toEqual({
      enabled: true,
      alive: false,
      lastHeartbeat: null,
    });

    stub.values[WORKER_KEY] = stale;
    stub.values[WA_KEY] = now;

    const staleWorker = await GET();
    expect(staleWorker.status).toBe(503);
    const body = await staleWorker.json();
    expect(body.status).toBe('unready');
    expect(body.worker).toEqual({ alive: false, lastHeartbeat: stale });
  });

  it('returns unready when Postgres is unreachable', async () => {
    stub.pgOk = false;
    const now = new Date().toISOString();
    stub.values[WORKER_KEY] = now;

    const { GET } = await import('../src/app/api/ready/route');
    const res = await GET();
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.status).toBe('unready');
    expect(body.postgres).toEqual({ ok: false });
  });

  it('returns unready when Redis is unreachable', async () => {
    stub.throwOnGet = true;

    const { GET } = await import('../src/app/api/ready/route');
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      ok: false,
      status: 'unready',
      postgres: { ok: true },
      redis: { ok: false },
      worker: { alive: false, lastHeartbeat: null },
      messaging: { enabled: false, alive: false, lastHeartbeat: null },
      waRunner: { alive: false, lastHeartbeat: null },
    });
  });

  it('returns unready 503 when REDIS_URL is unset (INF-01 never false-greens)', async () => {
    delete process.env.REDIS_URL;

    const { GET } = await import('../src/app/api/ready/route');
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      ok: false,
      status: 'unknown',
      postgres: { ok: true },
      redis: { ok: false },
      worker: { alive: false, lastHeartbeat: null },
      messaging: { enabled: false, alive: false, lastHeartbeat: null },
      waRunner: { alive: false, lastHeartbeat: null },
    });
  });
});

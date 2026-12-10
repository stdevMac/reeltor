import { describe, expect, it } from 'vitest';
import {
  buildHeartbeatPayload,
  collectQueueAges,
  MAX_VIDEO_WAITING_AGE_MS,
  mergeQueueActivity,
  oldestWaitingAgeMs,
  serializeHeartbeat,
  type WaitingAgeQueue,
} from '../src/heartbeat.js';
import { evaluateWorkerHeartbeat } from '../src/heartbeat-health.mjs';

function fakeQueue(
  name: string,
  jobs: Array<{ timestamp: number }>,
): WaitingAgeQueue {
  return {
    name,
    async getJobs(_types, _start, _end, asc) {
      const sorted = [...jobs].sort((a, b) =>
        asc ? a.timestamp - b.timestamp : b.timestamp - a.timestamp,
      );
      // Mirror BullMQ end=0 → only the first element after sort.
      return sorted.slice(0, 1);
    },
  };
}

describe('heartbeat payload', () => {
  it('serializes at + per-queue oldest waiting ages', () => {
    const at = '2026-07-16T12:00:00.000Z';
    const payload = buildHeartbeatPayload(at, {
      'process-video': { oldestWaitingAgeMs: 12_000 },
      'scrape-listing': { oldestWaitingAgeMs: null },
    });
    expect(JSON.parse(serializeHeartbeat(payload))).toEqual({
      at,
      queues: {
        'process-video': { oldestWaitingAgeMs: 12_000 },
        'scrape-listing': { oldestWaitingAgeMs: null },
      },
    });
  });

  it('oldestWaitingAgeMs returns null on empty waiting queue', async () => {
    const age = await oldestWaitingAgeMs(fakeQueue('process-video', []));
    expect(age).toBeNull();
  });

  it('oldestWaitingAgeMs uses the oldest waiting job timestamp', async () => {
    const now = 1_000_000;
    const age = await oldestWaitingAgeMs(
      fakeQueue('process-video', [
        { timestamp: now - 5_000 },
        { timestamp: now - 40_000 },
      ]),
      now,
    );
    // getJobs(..., asc=true) returns oldest first; we only read index 0.
    // Our fake returns the single oldest after sort+slice.
    expect(age).toBe(40_000);
  });

  it('collectQueueAges maps each queue by name', async () => {
    const now = 2_000_000;
    const ages = await collectQueueAges(
      [
        fakeQueue('process-video', [{ timestamp: now - 9_000 }]),
        fakeQueue('scrape-listing', []),
      ],
      now,
    );
    expect(ages).toEqual({
      'process-video': { oldestWaitingAgeMs: 9_000 },
      'scrape-listing': { oldestWaitingAgeMs: null },
    });
  });

  it('mergeQueueActivity stamps lastActivityAt as ISO for queues with recorded activity', () => {
    const at = '2026-07-16T12:00:00.000Z';
    const activityMs = Date.parse('2026-07-16T11:59:30.000Z');
    const queues = mergeQueueActivity(
      {
        'process-video': { oldestWaitingAgeMs: 30_000 },
        'scrape-listing': { oldestWaitingAgeMs: null },
      },
      { 'process-video': activityMs },
    );
    expect(queues['process-video']).toEqual({
      oldestWaitingAgeMs: 30_000,
      lastActivityAt: new Date(activityMs).toISOString(),
    });
    // Queues with no recorded activity carry no lastActivityAt (legacy shape).
    expect(queues['scrape-listing']).toEqual({ oldestWaitingAgeMs: null });
  });
});

describe('evaluateWorkerHeartbeat (healthcheck logic)', () => {
  const now = Date.parse('2026-07-16T12:00:00.000Z');
  const freshAt = new Date(now - 5_000).toISOString();

  it('accepts a fresh legacy ISO timestamp', () => {
    const result = evaluateWorkerHeartbeat(freshAt, { now, maxAgeMs: 45_000 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.at).toBe(freshAt);
      expect(result.oldestVideoWaitMs).toBeNull();
    }
  });

  it('accepts a fresh JSON payload with empty video queue', () => {
    const raw = serializeHeartbeat(
      buildHeartbeatPayload(freshAt, {
        'process-video': { oldestWaitingAgeMs: null },
      }),
    );
    const result = evaluateWorkerHeartbeat(raw, { now, maxAgeMs: 45_000 });
    expect(result.ok).toBe(true);
  });

  it('accepts a fresh JSON payload with a short video wait', () => {
    const raw = serializeHeartbeat(
      buildHeartbeatPayload(freshAt, {
        'process-video': { oldestWaitingAgeMs: 60_000 },
      }),
    );
    const result = evaluateWorkerHeartbeat(raw, {
      now,
      maxAgeMs: 45_000,
      maxVideoWaitMs: MAX_VIDEO_WAITING_AGE_MS,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.oldestVideoWaitMs).toBe(60_000);
  });

  it('fails when heartbeat is missing', () => {
    const result = evaluateWorkerHeartbeat(null, { now });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/missing/i);
  });

  it('fails when heartbeat is stale even if queues look fine', () => {
    const staleAt = new Date(now - 90_000).toISOString();
    const raw = serializeHeartbeat(
      buildHeartbeatPayload(staleAt, {
        'process-video': { oldestWaitingAgeMs: null },
      }),
    );
    const result = evaluateWorkerHeartbeat(raw, { now, maxAgeMs: 45_000 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/stale/i);
  });

  it('fails when process-video oldest waiter exceeds 30 min while heartbeat is fresh', () => {
    const raw = serializeHeartbeat(
      buildHeartbeatPayload(freshAt, {
        'process-video': {
          oldestWaitingAgeMs: MAX_VIDEO_WAITING_AGE_MS + 1,
        },
      }),
    );
    const result = evaluateWorkerHeartbeat(raw, {
      now,
      maxAgeMs: 45_000,
      maxVideoWaitMs: MAX_VIDEO_WAITING_AGE_MS,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/process-video/);
      expect(result.reason).toMatch(/exceeds/);
    }
  });

  it('does not fail on a long scrape wait alone (video queue is the gate)', () => {
    const raw = serializeHeartbeat(
      buildHeartbeatPayload(freshAt, {
        'process-video': { oldestWaitingAgeMs: null },
        'scrape-listing': {
          oldestWaitingAgeMs: MAX_VIDEO_WAITING_AGE_MS * 2,
        },
      }),
    );
    const result = evaluateWorkerHeartbeat(raw, {
      now,
      maxAgeMs: 45_000,
      maxVideoWaitMs: MAX_VIDEO_WAITING_AGE_MS,
    });
    expect(result.ok).toBe(true);
  });

  it('stays healthy on a deep backlog while the worker is still completing jobs', () => {
    // A genuine backlog (arrivals > render throughput) ages the oldest waiter
    // past 30 min while the worker healthily finishes ~8-min renders. Recent
    // activity means NOT wedged → do not restart a healthy worker.
    const raw = serializeHeartbeat(
      buildHeartbeatPayload(freshAt, {
        'process-video': {
          oldestWaitingAgeMs: MAX_VIDEO_WAITING_AGE_MS + 10 * 60_000,
          lastActivityAt: new Date(now - 20_000).toISOString(),
        },
      }),
    );
    const result = evaluateWorkerHeartbeat(raw, {
      now,
      maxAgeMs: 45_000,
      maxVideoWaitMs: MAX_VIDEO_WAITING_AGE_MS,
    });
    expect(result.ok).toBe(true);
  });

  it('fails when the oldest waiter exceeds the threshold AND there is no recent activity', () => {
    const raw = serializeHeartbeat(
      buildHeartbeatPayload(freshAt, {
        'process-video': {
          oldestWaitingAgeMs: MAX_VIDEO_WAITING_AGE_MS + 60_000,
          lastActivityAt: new Date(
            now - (MAX_VIDEO_WAITING_AGE_MS + 5 * 60_000),
          ).toISOString(),
        },
      }),
    );
    const result = evaluateWorkerHeartbeat(raw, {
      now,
      maxAgeMs: 45_000,
      maxVideoWaitMs: MAX_VIDEO_WAITING_AGE_MS,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/process-video/);
      expect(result.reason).toMatch(/wedged|exceeds|no activity/i);
    }
  });

  it('legacy payload without lastActivityAt keeps absolute-age behavior (old waiter fails)', () => {
    const raw = serializeHeartbeat(
      buildHeartbeatPayload(freshAt, {
        'process-video': {
          oldestWaitingAgeMs: MAX_VIDEO_WAITING_AGE_MS + 1,
        },
      }),
    );
    const result = evaluateWorkerHeartbeat(raw, {
      now,
      maxAgeMs: 45_000,
      maxVideoWaitMs: MAX_VIDEO_WAITING_AGE_MS,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/process-video/);
  });
});

describe('SCRAPE_CONCURRENCY isolation (env default)', () => {
  it('defaults SCRAPE_CONCURRENCY to 2 independent of WORKER_CONCURRENCY', async () => {
    // env.ts parses at import time — set env before dynamic import.
    const priorWorker = process.env.WORKER_CONCURRENCY;
    const priorScrape = process.env.SCRAPE_CONCURRENCY;
    const priorDb = process.env.DATABASE_URL;
    const priorRedis = process.env.REDIS_URL;
    try {
      process.env.WORKER_CONCURRENCY = '4';
      delete process.env.SCRAPE_CONCURRENCY;
      process.env.DATABASE_URL =
        process.env.DATABASE_URL ?? 'postgres://stub:stub@localhost:5432/stub';
      process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
      // Force a fresh module so zod re-parses process.env.
      const id = `../src/env.js?t=${Date.now()}`;
      const { env } = await import(id);
      expect(env.WORKER_CONCURRENCY).toBe(4);
      expect(env.SCRAPE_CONCURRENCY).toBe(2);
    } finally {
      if (priorWorker === undefined) delete process.env.WORKER_CONCURRENCY;
      else process.env.WORKER_CONCURRENCY = priorWorker;
      if (priorScrape === undefined) delete process.env.SCRAPE_CONCURRENCY;
      else process.env.SCRAPE_CONCURRENCY = priorScrape;
      if (priorDb === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = priorDb;
      if (priorRedis === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = priorRedis;
    }
  });
});

import { describe, expect, it, vi } from 'vitest';
import {
  createJobRouter,
  IMPORT_JOBS,
  MEDIA_JOBS,
  NOTIFICATION_JOBS,
  QUEUE_NAMES,
  WORKER_CONCURRENCY_DEFAULTS,
} from '../src/queues.js';
import {
  registerSchedules,
  SCHEDULE_DEFINITIONS,
  type RepeatableQueueLike,
} from '../src/scheduler.js';

describe('3-queue job routing', () => {
  it('uses conservative concurrency defaults for 2 GB VPS', () => {
    expect(WORKER_CONCURRENCY_DEFAULTS).toEqual({
      media: 1,
      imports: 2,
      notifications: 4,
    });
  });

  it('routes media jobs by job.name and rejects unknown names', async () => {
    const render = vi.fn(async () => {});
    const classify = vi.fn(async () => {});
    const router = createJobRouter(QUEUE_NAMES.media, {
      [MEDIA_JOBS.VIDEO_RENDER]: render,
      [MEDIA_JOBS.PHOTO_CLASSIFY]: classify,
    });

    await router({ id: 'j1', name: MEDIA_JOBS.VIDEO_RENDER, data: { videoId: 'v1' } });
    await router({ id: 'j2', name: MEDIA_JOBS.PHOTO_CLASSIFY, data: { photoId: 'p1' } });
    expect(render).toHaveBeenCalledTimes(1);
    expect(classify).toHaveBeenCalledTimes(1);

    await expect(
      router({ id: 'j3', name: 'unknown.job', data: {} }),
    ).rejects.toThrow(/\[media\] unknown job name "unknown\.job"/);
  });

  it('routes imports and notifications jobs by job.name', async () => {
    const scrape = vi.fn(async () => {});
    const outbound = vi.fn(async () => {});
    const importsRouter = createJobRouter(QUEUE_NAMES.imports, {
      [IMPORT_JOBS.SCRAPE_URL]: scrape,
    });
    const notificationsRouter = createJobRouter(QUEUE_NAMES.notifications, {
      [NOTIFICATION_JOBS.MESSAGING_OUTBOUND]: outbound,
    });

    await importsRouter({ id: 'i1', name: IMPORT_JOBS.SCRAPE_URL, data: { importId: 'im1' } });
    await notificationsRouter({
      id: 'n1',
      name: NOTIFICATION_JOBS.MESSAGING_OUTBOUND,
      data: { userId: 'u1' },
    });

    expect(scrape).toHaveBeenCalledTimes(1);
    expect(outbound).toHaveBeenCalledTimes(1);
  });
});

describe('unified cron scheduler', () => {
  it('registers all periodic schedules onto imports and notifications queues only', async () => {
    const importsCalls: Array<{
      id: string;
      name?: string;
      opts?: { removeOnComplete?: unknown; removeOnFail?: unknown };
    }> = [];
    const notificationsCalls: Array<{
      id: string;
      name?: string;
      opts?: { removeOnComplete?: unknown; removeOnFail?: unknown };
    }> = [];

    const importsQueue: RepeatableQueueLike = {
      async upsertJobScheduler(id, _repeat, tpl) {
        importsCalls.push({ id, name: tpl?.name, opts: tpl?.opts });
      },
    };
    const notificationsQueue: RepeatableQueueLike = {
      async upsertJobScheduler(id, _repeat, tpl) {
        notificationsCalls.push({ id, name: tpl?.name, opts: tpl?.opts });
      },
    };

    const count = await registerSchedules({ importsQueue, notificationsQueue });
    expect(count).toBe(SCHEDULE_DEFINITIONS.length);
    expect(importsCalls).toEqual([
      {
        id: 'stale-import-sweep-15min',
        name: IMPORT_JOBS.STALE_SWEEP,
        opts: { removeOnComplete: 50, removeOnFail: 100 },
      },
    ]);
    expect(notificationsCalls.length).toBe(SCHEDULE_DEFINITIONS.length - 1);
    for (const call of [...importsCalls, ...notificationsCalls]) {
      expect(call.opts).toEqual({ removeOnComplete: 50, removeOnFail: 100 });
    }
    // Ensure zero Kapso sweep schedules remain
    expect(
      notificationsCalls.some((c) => c.id.toLowerCase().includes('kapso')),
    ).toBe(false);
  });
});

import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { env } from '@/env';

/**
 * Consolidated 3-Queue BullMQ Producers (`media`, `imports`, `notifications`).
 *
 * Matches `apps/worker/src/queues.ts` job names so `apps/web` opens at most
 * 3 Queue handles backed by ONE shared Redis connection instead of dozens.
 */
export const QUEUE_NAMES = {
  media: 'media',
  imports: 'imports',
  notifications: 'notifications',
} as const;

export const MEDIA_JOBS = {
  VIDEO_RENDER: 'video.render',
  PHOTO_CLASSIFY: 'photo.classify',
  PHOTO_TOUCHUP: 'photo.touchup',
  MARKETING_POSTER: 'marketing.poster',
  VOICE_SAMPLE: 'voice.sample',
} as const;

export const IMPORT_JOBS = {
  SCRAPE_URL: 'import.scrape-url',
  DOWNLOAD_PHOTOS: 'import.download-photos',
  EXPAND_BATCH: 'import.expand-batch',
  TEXT_PARSE: 'import.text-parse',
  ENRICH: 'import.enrich',
} as const;

export const NOTIFICATION_JOBS = {
  EMAIL_VIEWING_REQUEST: 'email.viewing-request',
  EMAIL_ASSISTANT_SUPPORT: 'email.assistant-support',
  VIEWING_REMINDER: 'viewing.reminder',
  VIEWING_NOTIFICATION: 'viewing.notification',
  CALENDAR_EVENT_SYNC: 'calendar.event-sync',
  MESSAGING_OUTBOUND: 'messaging.outbound',
} as const;

export interface ScrapeListingJobData {
  importId: string;
  userId: string;
  orgId: string | null;
  url: string;
}

export interface ImportPhotosJobData {
  importId: string;
  userId: string;
  orgId: string | null;
}

export interface ClassifyPhotoJobData {
  photoId: string;
  userId: string;
  orgId: string | null;
  listingId: string;
  classificationGeneration: number;
}

declare global {
  // eslint-disable-next-line no-var
  var __reeltorQueueRedis__: IORedis | undefined;
  // eslint-disable-next-line no-var
  var __reeltorMediaQueue__: Queue | undefined;
  // eslint-disable-next-line no-var
  var __reeltorImportsQueue__: Queue | undefined;
  // eslint-disable-next-line no-var
  var __reeltorNotificationsQueue__: Queue | undefined;
}

function sharedConnection(): IORedis {
  return (
    globalThis.__reeltorQueueRedis__ ??
    (globalThis.__reeltorQueueRedis__ = new IORedis(env.REDIS_URL, {
      maxRetriesPerRequest: null,
    }))
  );
}

export const mediaQueue: Queue =
  globalThis.__reeltorMediaQueue__ ??
  (globalThis.__reeltorMediaQueue__ = new Queue(QUEUE_NAMES.media, {
    connection: sharedConnection(),
  }));

export const importsQueue: Queue =
  globalThis.__reeltorImportsQueue__ ??
  (globalThis.__reeltorImportsQueue__ = new Queue(QUEUE_NAMES.imports, {
    connection: sharedConnection(),
  }));

export const notificationsQueue: Queue =
  globalThis.__reeltorNotificationsQueue__ ??
  (globalThis.__reeltorNotificationsQueue__ = new Queue(
    QUEUE_NAMES.notifications,
    { connection: sharedConnection() },
  ));

/** Backward-compatible alias pointing to the consolidated `media` queue. */
export const videoQueue = mediaQueue;

function videoJobId(videoId: string, attemptToken: string): string {
  return `process-video_${videoId}_${attemptToken}`;
}

export function scrapeListingJobId(importId: string): string {
  return `scrape-listing_${importId}`;
}

export function importPhotosJobId(importId: string): string {
  return `import-photos_${importId}`;
}

export function classifyPhotoJobId(
  photoId: string,
  classificationGeneration = 1,
): string {
  return classificationGeneration === 1
    ? `classify-photo_${photoId}`
    : `classify-photo_${photoId}_g${classificationGeneration}`;
}

export async function enqueueVideo(
  videoId: string,
  attemptToken: string,
): Promise<void> {
  await mediaQueue.add(
    MEDIA_JOBS.VIDEO_RENDER,
    { videoId, attemptToken },
    {
      jobId: videoJobId(videoId, attemptToken),
      removeOnComplete: 1000,
      removeOnFail: 5000,
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: 30_000,
      },
    },
  );
}

export async function removeVideoJob(
  videoId: string,
  attemptToken: string,
): Promise<void> {
  const job = await mediaQueue.getJob(videoJobId(videoId, attemptToken));
  if (!job) return;
  try {
    await job.remove();
  } catch {
    // Active jobs cannot be removed; ignore.
  }
}

export async function enqueueClassifyPhoto(
  data: ClassifyPhotoJobData,
  opts?: { jobId?: string },
): Promise<void> {
  await mediaQueue.add(MEDIA_JOBS.PHOTO_CLASSIFY, data, {
    jobId:
      opts?.jobId ??
      classifyPhotoJobId(data.photoId, data.classificationGeneration),
    removeOnComplete: 1000,
    removeOnFail: 5000,
    attempts: 8,
    backoff: { type: 'exponential', delay: 15_000 },
  });
}

export async function enqueueScrapeListing(
  importId: string,
  userId: string,
  orgId: string | null,
  url: string,
  opts?: { jobId?: string },
): Promise<void> {
  await importsQueue.add(
    IMPORT_JOBS.SCRAPE_URL,
    { importId, userId, orgId, url },
    {
      jobId: opts?.jobId ?? scrapeListingJobId(importId),
      removeOnComplete: 1000,
      removeOnFail: 5000,
      attempts: 2,
      backoff: { type: 'exponential', delay: 15_000 },
    },
  );
}

export async function enqueueImportPhotos(
  importId: string,
  userId: string,
  orgId: string | null,
  opts?: { jobId?: string },
): Promise<void> {
  await importsQueue.add(
    IMPORT_JOBS.DOWNLOAD_PHOTOS,
    { importId, userId, orgId },
    {
      jobId: opts?.jobId ?? importPhotosJobId(importId),
      removeOnComplete: 1000,
      removeOnFail: 5000,
      attempts: 2,
      backoff: { type: 'exponential', delay: 30_000 },
    },
  );
}

export async function enqueueNotification(
  jobName: (typeof NOTIFICATION_JOBS)[keyof typeof NOTIFICATION_JOBS],
  data: Record<string, unknown>,
  opts?: { jobId?: string; delay?: number; attempts?: number },
): Promise<void> {
  await notificationsQueue.add(jobName, data, {
    jobId: opts?.jobId,
    delay: opts?.delay,
    attempts: opts?.attempts ?? 3,
    backoff: { type: 'exponential', delay: 15_000 },
    removeOnComplete: 1000,
    removeOnFail: 5000,
  });
}

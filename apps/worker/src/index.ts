// Sentry MUST be imported before anything else so its instrumentation
// hooks attach before BullMQ / ioredis / media modules load.
import './instrumentation.js';
import { env } from './env.js';

import { Worker, Queue, UnrecoverableError, type Job } from 'bullmq';
import { eq, lt } from 'drizzle-orm';
import { readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import IORedis from 'ioredis';
import type { AgentAlert } from './messaging/agent-alerts.js';
import { cleanOldPhotoLocations } from './photo-location-cleanup.js';
import { recordHandoffGivenUp } from './messaging/handoff-failure.js';
import {
  applyLiveAppUrl,
  db,
  getSetting,
  invalidateSettingsCache,
  markImportBatchFailed,
  markViewingRequestEmailDelivered,
  passOnLeadsOfPausedMembers,
  reencryptSettings,
  subscribeSettingsInvalidation,
  verificationTokens,
  videos,
  viewings,
  withVideoRenderLock,
} from '@reeltor/db';
import { processVideo } from '@reeltor/media';
import { configureSharpRuntime } from '@reeltor/media/ken-burns';
import { classifyScrapeFailure } from '@reeltor/scrapers';
import { geocode, type GeoMarket } from '@reeltor/listings/geo';
import { Sentry } from './instrumentation.js';
import { assertDiskAdmission, DiskAdmissionError } from './disk-admission.js';
import { reportJobFailure } from './report-failure.js';
import { videoWorkerOpts } from './worker-opts.js';
import {
  buildHeartbeatPayload,
  collectQueueAges,
  mergeQueueActivity,
  serializeHeartbeat,
  type WaitingAgeQueue,
} from './heartbeat.js';
import {
  createJobRouter,
  IMPORT_JOBS,
  MEDIA_JOBS,
  NOTIFICATION_JOBS,
  QUEUE_NAMES,
} from './queues.js';
import { registerSchedules } from './scheduler.js';
import {
  createBullMqPublishers,
  startOutboxPublisher,
  type ThreadResumePayload,
} from './outbox-publisher.js';
import {
  createVideoTerminalSettlementProcessor,
  failStrandedVideos,
  persistVideoTerminalSettlementIntent,
  reconcileFailedProcessVideoJobs,
  reconcileFailedVideoTerminalSettlementJobs,
  resolveRetainedLegacyVideoAttemptToken,
  VIDEO_TERMINAL_SETTLEMENT_JOB_OPTIONS,
  VIDEO_TERMINAL_SETTLEMENT_QUEUE,
  type VideoTerminalSettlementData,
} from './video-terminal-settlement.js';
import {
  normalizeClassifyPhotoJobData,
  processClassifyPhoto,
  settleClassifyPhotoTerminalFailure,
} from './classify-photo.js';
import { processImportPhotos } from './import-photos.js';
import { processScrapeListing } from './scrape-listing.js';
import { processExpandImportBatch } from './expand-import-batch.js';
import {
  handlePhotoTerminalFailure,
  handleScrapeTerminalFailure,
  isTerminalJobFailure,
} from './import-terminal-failure.js';
import { runStaleImportSweep } from './stale-import-sweep.js';
import { getEmailTransportAsync } from '@reeltor/storage-notify/email';
import { runOwnerReportSweep, makeDefaultOwnerReportDeps } from './owner-report-sweep.js';
import { runWaHealthAlarm, makeDefaultWaHealthAlarmDeps } from './wa-health-alarm.js';
import type { opsAlert } from './ops-alert.js';
import { runLeadDormancySweep, defaultLeadDormancySweepDeps } from './lead-dormancy-sweep.js';
import { runLeadClaimSweep, defaultLeadClaimSweepDeps } from './lead-claim-sweep.js';
import { runDailyBriefing, makeDefaultBriefingDeps } from './daily-briefing.js';
import { runWeeklyDigest, makeDefaultWeeklyDigestDeps } from './weekly-digest.js';
import { runEscalationReping, makeDefaultEscalationRepingDeps } from './escalation-reping.js';
import { runViewingSweep } from './viewing-sweep.js';
import { runViewingOutcomeSweep } from './viewing-outcome-sweep.js';
import { runViewingReminder } from './viewing-reminder.js';
import { runCalendarEventSync, runCalendarSync } from './calendar-sync.js';
import { purgeStaleWebChats } from './web-chat-purge.js';
import {
  defaultMarketingReminderSweepDeps,
  runMarketingReminderSweep,
} from './marketing-reminder-sweep.js';
import {
  defaultDataCleanupSweepDeps,
  runDataCleanupSweep,
} from './data-cleanup-sweep.js';
import { buildDefaultRetentionDeps, runRetentionSweep } from './retention-sweep.js';
import { runOpsAlertSweep } from './ops-alert-sweep.js';
import { deliverAssistantSupportEmail } from './assistant-support-email.js';
import { deliverViewingRequestEmail } from './viewing-request-email.js';
import {
  cappedExponentialDelayMs,
  clampLegacyReminderRetries,
  viewingHandoffJobOptions,
  threadResumeJobOptions,
  viewingReminderJobOptions,
  waOutboundHandoffJobOptions,
} from './viewing-handoff-policy.js';
import {
  startMessagingModule,
  type ViewingNotificationHandoffData,
  type WaOutboundHandoffData,
} from './messaging/runtime.js';
import { postViewingNoticeToWebChat } from './messaging/viewing-web-chat.js';

// Bound Sharp/libvips memory cache & thread concurrency on small VPS containers.
configureSharpRuntime({ cache: false, concurrency: 2 });

// Best-effort startup sweeper for orphaned media temp files/dirs older than 2h.
const TMP_ORPHAN_PREFIXES = [
  'reeltor-',
  'kb-',
  'vo-',
  'veo-',
  'fal-',
  'gveo-',
] as const;
const TMP_ORPHAN_MAX_AGE_MS = 2 * 60 * 60 * 1000;

async function sweepStaleTmpOrphans(dir = tmpdir()): Promise<number> {
  const cutoff = Date.now() - TMP_ORPHAN_MAX_AGE_MS;
  let removed = 0;
  try {
    const entries = await readdir(dir);
    for (const name of entries) {
      if (!TMP_ORPHAN_PREFIXES.some((p) => name.startsWith(p))) continue;
      const fullPath = join(dir, name);
      try {
        const st = await stat(fullPath);
        if (st.mtimeMs < cutoff) {
          await rm(fullPath, { recursive: true, force: true });
          removed += 1;
        }
      } catch {
        // Ignore race or permission errors on individual temp entries.
      }
    }
  } catch (err) {
    console.warn('[worker] /tmp orphan sweep failed:', err);
  }
  return removed;
}

void sweepStaleTmpOrphans().then((n) => {
  if (n > 0) console.log(`[worker] swept ${n} stale /tmp media orphan(s)`);
});

const REDIS_URL = env.REDIS_URL;
const MEDIA_CONCURRENCY = env.MEDIA_CONCURRENCY;
const IMPORTS_CONCURRENCY = env.IMPORTS_CONCURRENCY;
const NOTIFICATIONS_CONCURRENCY = env.NOTIFICATIONS_CONCURRENCY;

const HEARTBEAT_KEY = 'reeltor:worker:heartbeat';
const HEARTBEAT_INTERVAL_MS = 15_000;
const HEARTBEAT_TTL_S = 45;

const connection = new IORedis(REDIS_URL, { maxRetriesPerRequest: null });
connection.on('error', (err) => {
  console.error('[worker:redis] connection error:', err.message);
});

const DEFAULT_QUEUE_JOB_OPTIONS = {
  removeOnComplete: { count: 200, age: 86_400 },
  removeOnFail: { count: 500, age: 7 * 86_400 },
} as const;

// ── BullMQ client registry (3 Queues + 3 Workers) ─────────────────────────
type ClosableClient = { readonly name?: string; close(): Promise<void> };
const trackedWorkers: ClosableClient[] = [];
const trackedQueues: ClosableClient[] = [];

function trackWorker<T extends ClosableClient>(client: T): T {
  trackedWorkers.push(client);
  return client;
}

function trackQueue<T extends ClosableClient>(client: T): T {
  trackedQueues.push(client);
  return client;
}

const mediaQueue = trackQueue(
  new Queue(QUEUE_NAMES.media, {
    connection,
    defaultJobOptions: DEFAULT_QUEUE_JOB_OPTIONS,
  }),
);
const importsQueue = trackQueue(
  new Queue(QUEUE_NAMES.imports, {
    connection,
    defaultJobOptions: DEFAULT_QUEUE_JOB_OPTIONS,
  }),
);
const notificationsQueue = trackQueue(
  new Queue(QUEUE_NAMES.notifications, {
    connection,
    defaultJobOptions: DEFAULT_QUEUE_JOB_OPTIONS,
  }),
);

const lastActivityMs: Record<string, number> = {};
function recordActivity(queueName: string): void {
  lastActivityMs[queueName] = Date.now();
}

// ── Shared enqueue helpers onto the 3 consolidated queues ─────────────────
async function enqueueImportPhotos(
  importId: string,
  userId: string,
  orgId: string | null,
  jobId = `import-photos_${importId}`,
): Promise<void> {
  await importsQueue.add(
    IMPORT_JOBS.DOWNLOAD_PHOTOS,
    { importId, userId, orgId },
    {
      jobId,
      removeOnComplete: 1000,
      removeOnFail: 5000,
      attempts: 2,
      backoff: { type: 'exponential', delay: 30_000 },
    },
  );
}

async function enqueueScrapeListing(
  data: {
    importId: string;
    userId: string;
    orgId: string | null;
    url: string;
  },
  jobId: string,
): Promise<void> {
  await importsQueue.add(IMPORT_JOBS.SCRAPE_URL, data, {
    jobId,
    removeOnComplete: 1000,
    removeOnFail: 5000,
    attempts: 2,
    backoff: { type: 'exponential', delay: 15_000 },
  });
}

async function enqueueExpandImportBatch(
  data: { batchId: string; userId: string; orgId: string | null },
  jobId: string,
): Promise<void> {
  await importsQueue.add(IMPORT_JOBS.EXPAND_BATCH, data, {
    jobId,
    removeOnComplete: 1000,
    removeOnFail: 5000,
    attempts: 2,
    backoff: { type: 'exponential', delay: 30_000 },
  });
}

async function enqueueClassifyPhoto(
  data: {
    photoId: string;
    userId: string;
    orgId: string | null;
    listingId: string;
    classificationGeneration: number;
  },
  jobId: string,
): Promise<void> {
  await mediaQueue.add(MEDIA_JOBS.PHOTO_CLASSIFY, data, {
    jobId,
    removeOnComplete: 1000,
    removeOnFail: 5000,
    attempts: 8,
    backoff: { type: 'exponential', delay: 15_000 },
  });
}

// ── Brand name set in the UI ──────────────────────────────────────────────
// Bot replies, digests and alerts read PRODUCT_NAME from the environment, so
// mirror the live setting there (falling back to the value we booted with).
const bootProductName = process.env.PRODUCT_NAME;
async function applyLiveProductName(): Promise<void> {
  // Resolve against the boot value: the live one is what this function wrote.
  const live = await getSetting('PRODUCT_NAME', {
    env: { ...process.env, PRODUCT_NAME: bootProductName },
  }).catch(() => undefined);
  const name = live?.trim() || bootProductName?.trim();
  if (name) process.env.PRODUCT_NAME = name;
  else delete process.env.PRODUCT_NAME;
}
await applyLiveProductName();

// Finishes an APP_ENCRYPTION_KEY change, so the previous key can be removed.
await reencryptSettings()
  .then(({ reencrypted, unreadable }) => {
    if (reencrypted > 0) {
      console.log(`[worker] stored ${reencrypted} secret setting(s) under the current encryption key`);
    }
    if (unreadable.length > 0) {
      console.error(`[worker] no configured encryption key can read: ${unreadable.join(', ')}`);
    }
  })
  .catch((err) => console.error('[worker] could not re-encrypt settings', err));

void cleanOldPhotoLocations().catch((err) =>
  console.error('[worker] could not remove locations from older photos', err),
);

// ── Embedded Messaging Module (folded wa-runner) ──────────────────────────
const messaging = await startMessagingModule({
  redisUrl: REDIS_URL,
  skipSettingsSubscription: true,
  enqueueDeferredEscalation: async (job, deferUntil) => {
    const delay = Math.max(0, deferUntil - Date.now());
    await notificationsQueue.add(
      NOTIFICATION_JOBS.MESSAGING_DEFERRED_ESCALATION,
      job,
      {
        delay,
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 1000,
        removeOnFail: 1000,
      },
    );
  },
});

// ── Cross-process live instance_settings invalidation subscriber ──────────
// Keeps @reeltor/db's settings cache synchronized with /app/settings/integrations
// saves in apps/web and live-reloads the embedded messaging runtime with zero restarts.
await applyLiveAppUrl();
const settingsSubRedis = new IORedis(REDIS_URL, { maxRetriesPerRequest: null });
settingsSubRedis.on('error', (err) => {
  console.error('[worker:settings-sub] redis error:', err.message);
});
await subscribeSettingsInvalidation(settingsSubRedis, () => {
  invalidateSettingsCache();
  console.log('[worker] settings invalidated — cache cleared and reloading messaging');
  void Promise.all([applyLiveAppUrl(), applyLiveProductName()]).then(() => messaging.reload());
}).catch((err) => {
  console.warn('[worker] failed to subscribe to settings invalidation:', err);
});
// Catches up when Postgres was not ready at boot or an invalidation was missed.
setInterval(() => void Promise.all([applyLiveAppUrl(), applyLiveProductName()]), 60_000).unref();

// ── 1. Media Worker (concurrency: 1) ──────────────────────────────────────
const settleVideoTerminal = createVideoTerminalSettlementProcessor();
const reconciledTerminalSourceJobs = new Set<string>();
const redrivenSettlementJobs = new Set<string>();

type ProcessVideoJobData = { videoId: string; attemptToken?: string };

const mediaRouter = createJobRouter(QUEUE_NAMES.media, {
  [MEDIA_JOBS.VIDEO_RENDER]: async (job) => {
    const data = job.data as ProcessVideoJobData;
    const { videoId } = data;
    let attemptToken = data.attemptToken;
    if (!attemptToken) {
      const [video] = await db
        .select({ attemptToken: videos.attemptToken })
        .from(videos)
        .where(eq(videos.id, videoId))
        .limit(1);
      if (!video) throw new Error(`video ${videoId} not found`);
      attemptToken = video.attemptToken;
      await job.updateData?.({ videoId, attemptToken });
      data.attemptToken = attemptToken;
    }
    console.log(`[media:video.render] processing ${videoId}`);
    try {
      const disk = await assertDiskAdmission();
      console.log(
        `[media:video.render] disk admission ok path=${disk.path} free=${disk.freeBytes}`,
      );
    } catch (err) {
      if (err instanceof DiskAdmissionError) {
        console.warn(
          `[media:video.render] disk admission denied for ${videoId}: ${err.message}`,
        );
      }
      throw err;
    }
    const isFinalAttempt =
      (job.attemptsMade ?? 0) + 1 >= (job.opts?.attempts ?? 1);
    try {
      await withVideoRenderLock(videoId, () =>
        processVideo(videoId, { isFinalAttempt, attemptToken }),
      );
    } catch (err) {
      if (
        err &&
        typeof err === 'object' &&
        (err as { retryable?: boolean }).retryable === false
      ) {
        throw new UnrecoverableError(
          err instanceof Error ? err.message : String(err),
        );
      }
      throw err;
    }
    console.log(`[media:video.render] done ${videoId}`);
  },

  [MEDIA_JOBS.VIDEO_TERMINAL_SETTLEMENT]: async (job) => {
    await settleVideoTerminal({
      data: job.data as VideoTerminalSettlementData,
    });
  },

  [MEDIA_JOBS.PHOTO_CLASSIFY]: async (job) => {
    const data = job.data as {
      photoId: string;
      userId: string;
      orgId: string | null;
      listingId: string;
      classificationGeneration?: number;
      classificationClaimToken?: string;
    };
    try {
      console.log(`[media:photo.classify] processing ${data.photoId}`);
      const normalizedData = await normalizeClassifyPhotoJobData(data, job.id);
      if (!normalizedData) {
        throw new Error('classification_job_invalid');
      }
      const isFinalAttempt =
        (job.attemptsMade ?? 0) + 1 >= (job.opts?.attempts ?? 1);
      const result = await processClassifyPhoto(normalizedData, {
        isFinalAttempt,
        onClaim: async (classificationClaimToken) => {
          const durableData = { ...normalizedData, classificationClaimToken };
          await job.updateData?.(durableData);
          job.data = durableData;
        },
      });
      if (!result.ok && result.error === 'classification_claim_active') {
        throw new Error('classification_claim_active');
      }
      console.log(`[media:photo.classify] done ${data.photoId}`);
    } catch (error) {
      const observed = error instanceof Error ? error : new Error(String(error));
      reportJobFailure(observed, {
        queue: `${QUEUE_NAMES.media}:${MEDIA_JOBS.PHOTO_CLASSIFY}`,
        jobId: job.id,
        data: { photoId: data.photoId, listingId: data.listingId },
      });
      const boundedCodes = new Set([
        'classification_job_invalid',
        'classification_claim_active',
        'classification_configuration_unavailable',
        'classification_provider_unavailable',
        'classification_invalid_response',
        'classification_outcome_unknown',
        'classification_claim_expired',
        'classification_internal_error',
      ]);
      throw new Error(
        boundedCodes.has(observed.message)
          ? observed.message
          : 'classification_internal_error',
      );
    }
  },

  [MEDIA_JOBS.PHOTO_TOUCHUP]: async (job) => {
    console.log(`[media:photo.touchup] acknowledged ${job.id}`);
  },

  [MEDIA_JOBS.MARKETING_POSTER]: async (job) => {
    console.log(`[media:marketing.poster] acknowledged ${job.id}`);
  },

  [MEDIA_JOBS.VOICE_SAMPLE]: async (job) => {
    console.log(`[media:voice.sample] acknowledged ${job.id}`);
  },
});

const mediaWorker = trackWorker(
  new Worker(
    QUEUE_NAMES.media,
    async (job: Job) => {
      await mediaRouter(job);
    },
    { connection, concurrency: MEDIA_CONCURRENCY, ...videoWorkerOpts },
  ),
);

mediaWorker.on('completed', (job) => {
  recordActivity(QUEUE_NAMES.media);
  console.log(`[media] completed ${job.name} (${job.id})`);
});

mediaWorker.on('failed', async (job, err) => {
  recordActivity(QUEUE_NAMES.media);
  console.error(`[media] failed ${job?.name} (${job?.id}):`, err.message);
  reportJobFailure(err, {
    queue: `${QUEUE_NAMES.media}:${job?.name ?? 'unknown'}`,
    jobId: job?.id,
    data: job?.data,
  });

  if (!job) return;

  if (
    job.name === MEDIA_JOBS.VIDEO_RENDER &&
    (job.attemptsMade >= (job.opts.attempts ?? 1) ||
      err.name === 'UnrecoverableError')
  ) {
    try {
      const data = job.data as ProcessVideoJobData;
      const attemptToken =
        data.attemptToken ??
        (await resolveRetainedLegacyVideoAttemptToken(data.videoId));
      if (!attemptToken) {
        Sentry.captureException(
          new Error('terminal video.render job missing attemptToken'),
          { level: 'fatal', extra: { jobId: job.id, videoId: data.videoId } },
        );
        return;
      }
      const sourceJobId = String(job.id ?? data.videoId);
      await persistVideoTerminalSettlementIntent({
        videoId: data.videoId,
        attemptToken,
        errorMessage: err.message,
        sourceJobId,
      });
      reconciledTerminalSourceJobs.add(sourceJobId);
    } catch (intentErr) {
      console.error('[media] terminal settlement intent failed', intentErr);
      Sentry.captureException(intentErr, { level: 'fatal' });
    }
  } else if (
    job.name === MEDIA_JOBS.PHOTO_CLASSIFY &&
    isTerminalJobFailure(job, err)
  ) {
    try {
      const data = job.data as {
        photoId: string;
        userId: string;
        orgId: string | null;
        listingId: string;
        classificationGeneration?: number;
        classificationClaimToken?: string;
      };
      if (data.classificationClaimToken) {
        const normalizedData = await normalizeClassifyPhotoJobData(data, job.id);
        if (normalizedData) {
          await settleClassifyPhotoTerminalFailure(
            normalizedData,
            data.classificationClaimToken,
            err,
          );
        }
      }
    } catch (settlementError) {
      console.error('[media:photo.classify] terminal failure settlement failed', settlementError);
    }
  }
});

// ── 2. Imports Worker (concurrency: 2) ────────────────────────────────────
const importsRouter = createJobRouter(QUEUE_NAMES.imports, {
  [IMPORT_JOBS.SCRAPE_URL]: async (job) => {
    const data = job.data as {
      importId: string;
      userId: string;
      orgId: string | null;
      url: string;
    };
    console.log(`[imports:scrape-url] processing ${data.importId}`);
    await processScrapeListing(data, {
      enqueuePhotos: enqueueImportPhotos,
      geocode: async (query, market) =>
        geocode(query, { market: (market as GeoMarket | null) ?? null }),
    });
    console.log(`[imports:scrape-url] done ${data.importId}`);
  },

  [IMPORT_JOBS.DOWNLOAD_PHOTOS]: async (job) => {
    const data = job.data as {
      importId: string;
      userId: string;
      orgId: string | null;
    };
    console.log(`[imports:download-photos] processing ${data.importId}`);
    await processImportPhotos(data);
    console.log(`[imports:download-photos] done ${data.importId}`);
  },

  [IMPORT_JOBS.EXPAND_BATCH]: async (job) => {
    const data = job.data as {
      batchId: string;
      userId: string;
      orgId: string | null;
    };
    console.log(`[imports:expand-batch] processing ${data.batchId}`);
    await processExpandImportBatch(data, {
      enqueueScrape: enqueueScrapeListing,
    });
    console.log(`[imports:expand-batch] done ${data.batchId}`);
  },

  [IMPORT_JOBS.TEXT_PARSE]: async (job) => {
    console.log(`[imports:text-parse] acknowledged ${job.id}`);
  },

  [IMPORT_JOBS.ENRICH]: async (job) => {
    console.log(`[imports:enrich] acknowledged ${job.id}`);
  },

  [IMPORT_JOBS.STALE_SWEEP]: async () => {
    const res = await runStaleImportSweep({
      olderThanMinutes: 30,
      hasLiveScrapeJob: async (importId) => {
        const state = await importsQueue.getJobState(`scrape-listing_${importId}`);
        return !['unknown', 'completed', 'failed'].includes(state);
      },
    });
    console.log(`[imports:stale-sweep] reaped=${res.reaped}`);
  },
});

const importsWorker = trackWorker(
  new Worker(
    QUEUE_NAMES.imports,
    async (job: Job) => {
      await importsRouter(job);
    },
    {
      connection,
      concurrency: IMPORTS_CONCURRENCY,
      lockDuration: 5 * 60 * 1000,
    },
  ),
);

importsWorker.on('completed', (job) => {
  recordActivity(QUEUE_NAMES.imports);
  console.log(`[imports] completed ${job.name} (${job.id})`);
});

importsWorker.on('failed', async (job, err) => {
  recordActivity(QUEUE_NAMES.imports);
  console.error(`[imports] failed ${job?.name} (${job?.id}):`, err.message);
  reportJobFailure(err, {
    queue: `${QUEUE_NAMES.imports}:${job?.name ?? 'unknown'}`,
    jobId: job?.id,
    data: job?.data,
  });

  if (!job || !isTerminalJobFailure(job, err)) return;

  if (job.name === IMPORT_JOBS.SCRAPE_URL) {
    const { importId, userId, orgId, url } = job.data as {
      importId: string;
      userId: string;
      orgId: string | null;
      url: string;
    };
    await handleScrapeTerminalFailure(importId, { userId, orgId }, err, {
      sourceUrl: url,
    }).catch((e) => console.error('[imports:scrape-url] terminal handler failed', e));
  } else if (job.name === IMPORT_JOBS.DOWNLOAD_PHOTOS) {
    const { importId, userId, orgId } = job.data as {
      importId: string;
      userId: string;
      orgId: string | null;
    };
    await handlePhotoTerminalFailure(importId, { userId, orgId }, err).catch(
      (e) => console.error('[imports:download-photos] terminal handler failed', e),
    );
  } else if (job.name === IMPORT_JOBS.EXPAND_BATCH) {
    const { batchId } = job.data as { batchId: string };
    await markImportBatchFailed(
      batchId,
      classifyScrapeFailure(err.message),
    ).catch((e) => console.error('[imports:expand-batch] terminal handler failed', e));
  }
});

// ── 3. Notifications Worker (concurrency: 4) ──────────────────────────────
const notificationsRouter = createJobRouter(QUEUE_NAMES.notifications, {
  [NOTIFICATION_JOBS.EMAIL_VIEWING_REQUEST]: async (job) => {
    const { payload, idempotencyKey } = job.data as {
      payload: Parameters<typeof deliverViewingRequestEmail>[0];
      idempotencyKey: string;
    };
    await deliverViewingRequestEmail(payload, idempotencyKey);
  },

  [NOTIFICATION_JOBS.EMAIL_ASSISTANT_SUPPORT]: async (job) => {
    const { payload, idempotencyKey } = job.data as {
      payload: Parameters<typeof deliverAssistantSupportEmail>[0];
      idempotencyKey: string;
    };
    await deliverAssistantSupportEmail(payload, idempotencyKey);
  },

  [NOTIFICATION_JOBS.VIEWING_REMINDER]: async (job) => {
    clampLegacyReminderRetries(job as Job);
    const { viewingId } = job.data as { viewingId: string };
    await runViewingReminder({ viewingId });
  },

  [NOTIFICATION_JOBS.VIEWING_NOTIFICATION]: async (job) => {
    const data = job.data as ViewingNotificationHandoffData;
    await postViewingNoticeToWebChat(data.notification, (channel, message) =>
      connection.publish(channel, message),
    );
    await messaging.deliverViewingNotification(data);
  },

  [NOTIFICATION_JOBS.CALENDAR_EVENT_SYNC]: async (job) => {
    const { viewingId } = job.data as { viewingId: string };
    await runCalendarEventSync(viewingId);
  },

  [NOTIFICATION_JOBS.MESSAGING_OUTBOUND]: async (job) => {
    await messaging.deliverWaOutbound(job.data as WaOutboundHandoffData);
  },

  [NOTIFICATION_JOBS.MESSAGING_THREAD_RESUME]: async (job) => {
    await messaging.deliverThreadResume(job.data as ThreadResumePayload);
  },

  [NOTIFICATION_JOBS.MESSAGING_DEFERRED_ESCALATION]: async (job) => {
    await messaging.deliverDeferredEscalation(job.data as AgentAlert);
  },

  [NOTIFICATION_JOBS.SWEEP_OWNER_REPORT]: async () => {
    // Without email nobody would get it, and the week would count as sent.
    if ((await getEmailTransportAsync()).provider === 'log') return;
    const res = await runOwnerReportSweep(makeDefaultOwnerReportDeps());
    console.log(
      `[sweep:owner-report] sent=${res.sent} listings=${res.listings} costUsd=${res.costUsd.toFixed(4)}`,
    );
  },

  [NOTIFICATION_JOBS.SWEEP_WA_HEALTH_ALARM]: async () => {
    if (!messaging.isEnabled()) return;
    const res = await runWaHealthAlarm(
      makeDefaultWaHealthAlarmDeps(
        connection as unknown as Parameters<typeof opsAlert>[1]['redis'],
      ),
    );
    console.log(
      `[sweep:wa-health-alarm] alarmed=${res.alarmed} healthy=${res.healthy} skipped=${res.skipped}`,
    );
  },

  [NOTIFICATION_JOBS.SWEEP_LEAD_DORMANCY]: async () => {
    const res = await runLeadDormancySweep(defaultLeadDormancySweepDeps);
    console.log(`[sweep:lead-dormancy] warned=${res.warned} slept=${res.slept}`);
  },

  [NOTIFICATION_JOBS.SWEEP_LEAD_CLAIM]: async () => {
    const passedOn = await passOnLeadsOfPausedMembers();
    const res = await runLeadClaimSweep(defaultLeadClaimSweepDeps);
    console.log(`[sweep:lead-claim] passedOn=${passedOn} escalated=${res.escalated}`);
  },

  [NOTIFICATION_JOBS.SWEEP_DAILY_BRIEFING]: async () => {
    const res = await runDailyBriefing(makeDefaultBriefingDeps(connection));
    console.log(`[sweep:daily-briefing] sent=${res.sent} skipped=${res.skipped}`);
  },

  [NOTIFICATION_JOBS.SWEEP_WEEKLY_DIGEST]: async () => {
    const res = await runWeeklyDigest(makeDefaultWeeklyDigestDeps(connection));
    console.log(`[sweep:weekly-digest] sent=${res.sent} skipped=${res.skipped}`);
  },

  [NOTIFICATION_JOBS.SWEEP_ESCALATION_REPING]: async () => {
    const res = await runEscalationReping(
      makeDefaultEscalationRepingDeps(connection, (alert) =>
        messaging.deliverDeferredEscalation(alert),
      ),
    );
    console.log(
      `[sweep:escalation-reping] pinged=${res.pinged} skipped=${res.skipped}`,
    );
  },

  [NOTIFICATION_JOBS.SWEEP_VIEWING_EXPIRY]: async () => {
    const n = await runViewingSweep({ now: new Date() });
    console.log(`[sweep:viewing-expiry] expired=${n}`);
  },

  [NOTIFICATION_JOBS.SWEEP_VIEWING_OUTCOME]: async () => {
    const n = await runViewingOutcomeSweep({ now: new Date() });
    console.log(`[sweep:viewing-outcome] prompted=${n}`);
  },

  [NOTIFICATION_JOBS.SWEEP_CALENDAR_SYNC]: async () => {
    const n = await runCalendarSync({ now: new Date() });
    console.log(`[sweep:calendar-sync] refreshed=${n}`);
  },

  [NOTIFICATION_JOBS.SWEEP_WEB_CHAT_PURGE]: async () => {
    const n = await purgeStaleWebChats();
    console.log(`[sweep:web-chat-purge] purged=${n}`);
  },

  [NOTIFICATION_JOBS.SWEEP_MARKETING_REMINDER]: async () => {
    const n = await runMarketingReminderSweep(defaultMarketingReminderSweepDeps);
    console.log(`[sweep:marketing-reminder] reminded=${n}`);
  },

  [NOTIFICATION_JOBS.SWEEP_DATA_CLEANUP]: async () => {
    const res = await runDataCleanupSweep(defaultDataCleanupSweepDeps);
    // Sign-in links that nobody followed.
    await db.delete(verificationTokens).where(lt(verificationTokens.expires, new Date()));
    console.log(
      `[sweep:data-cleanup] claimed=${res.claimed} succeeded=${res.succeeded} retried=${res.retried} terminalFailed=${res.terminalFailed}`,
    );
  },

  [NOTIFICATION_JOBS.SWEEP_RETENTION]: async () => {
    const res = await runRetentionSweep(buildDefaultRetentionDeps());
    console.log(
      `[sweep:retention] dryRun=${res.dryRun} durationMs=${res.durationMs}`,
    );
  },

  [NOTIFICATION_JOBS.SWEEP_OPS_ALERT]: async () => {
    const sent = await runOpsAlertSweep(connection);
    if (sent > 0) console.log(`[sweep:ops-alert] sent=${sent}`);
  },
});

const notificationsWorker = trackWorker(
  new Worker(
    QUEUE_NAMES.notifications,
    async (job: Job) => {
      await notificationsRouter(job);
    },
    {
      connection,
      concurrency: NOTIFICATIONS_CONCURRENCY,
      settings: {
        backoffStrategy: (attemptsMade: number) =>
          cappedExponentialDelayMs(attemptsMade),
      },
    },
  ),
);

notificationsWorker.on('completed', (job) => {
  recordActivity(QUEUE_NAMES.notifications);
  console.log(`[notifications] completed ${job.name} (${job.id})`);
});

notificationsWorker.on('failed', (job, err) => {
  recordActivity(QUEUE_NAMES.notifications);
  console.error(`[notifications] failed ${job?.name} (${job?.id}):`, err.message);
  reportJobFailure(err, {
    queue: `${QUEUE_NAMES.notifications}:${job?.name ?? 'unknown'}`,
    jobId: job?.id,
  });
  if (
    job?.name === NOTIFICATION_JOBS.MESSAGING_OUTBOUND &&
    job.attemptsMade >= (job.opts.attempts ?? 1)
  ) {
    recordHandoffGivenUp(job.data as WaOutboundHandoffData).catch((recordErr: unknown) => {
      console.error('[notifications] could not mark message as not delivered', recordErr);
    });
  }
  if (
    job?.name === NOTIFICATION_JOBS.VIEWING_NOTIFICATION &&
    job.attemptsMade >= (job.opts.attempts ?? 1)
  ) {
    messaging
      .giveUpViewingNotification(job.data as ViewingNotificationHandoffData)
      .catch((notifyErr: unknown) => {
        console.error('[notifications] could not report an untold buyer', notifyErr);
      });
  }
  if (
    job?.name === NOTIFICATION_JOBS.MESSAGING_THREAD_RESUME &&
    job.attemptsMade >= (job.opts.attempts ?? 1)
  ) {
    messaging
      .giveUpThreadResume(job.data as ThreadResumePayload)
      .catch((notifyErr: unknown) => {
        console.error('[notifications] could not report an unanswered buyer', notifyErr);
      });
  }
});

// ── Register 1 Unified Cron Scheduler onto imports + notifications ────────
const scheduledCount = await registerSchedules({
  importsQueue,
  notificationsQueue,
});
console.log(`[scheduler] registered ${scheduledCount} periodic schedules`);

// ── Terminal video failure reconciliation loop ────────────────────────────
let terminalReconcileRunning = false;
async function reconcileTerminalFailures(): Promise<void> {
  if (terminalReconcileRunning) return;
  terminalReconcileRunning = true;
  try {
    const recovered = await reconcileFailedProcessVideoJobs(mediaQueue, {
      seen: reconciledTerminalSourceJobs,
    });
    // A settlement that ran out of retries (say, Postgres was down for a few
    // minutes) would otherwise leave its video "processing" forever.
    const redriven = await reconcileFailedVideoTerminalSettlementJobs(
      mediaQueue,
      { seen: redrivenSettlementJobs },
    );
    const stranded = await failStrandedVideos(mediaQueue);
    if (stranded > 0) {
      console.log(`[worker] failed ${stranded} video(s) without a render job`);
    }
    if (redriven > 0) {
      console.log(`[worker] redrove ${redriven} exhausted video settlement(s)`);
    }
    if (recovered > 0) {
      console.log(`[worker] reconciled ${recovered} terminal video intent(s)`);
    }
  } catch (err) {
    console.error('[worker] terminal video reconciliation failed', err);
    Sentry.captureException(err, { tags: { area: 'video-settlement-reconcile' } });
  } finally {
    terminalReconcileRunning = false;
  }
}
void reconcileTerminalFailures();
const terminalReconcileTimer = setInterval(reconcileTerminalFailures, 30_000);

// ── Transactional Outbox Publisher → 3 Queues ─────────────────────────────
const outboxPublishers = createBullMqPublishers({
  addScrapeListing: enqueueScrapeListing,
  addImportPhotos: (data, jobId) =>
    enqueueImportPhotos(data.importId, data.userId, data.orgId, jobId),
  addExpandImportBatch: enqueueExpandImportBatch,
  addClassifyPhoto: enqueueClassifyPhoto,
  publishWaOutbound: async (data, jobId) => {
    await notificationsQueue.add(
      NOTIFICATION_JOBS.MESSAGING_OUTBOUND,
      data,
      waOutboundHandoffJobOptions(jobId),
    );
  },
  publishThreadResume: async (data, jobId) => {
    await notificationsQueue.add(
      NOTIFICATION_JOBS.MESSAGING_THREAD_RESUME,
      data,
      threadResumeJobOptions(jobId),
    );
  },
  sendAssistantSupportEmail: deliverAssistantSupportEmail,
  sendViewingRequestEmail: deliverViewingRequestEmail,
  markViewingRequestEmailDelivered,
  publishViewingNotification: async (data, jobId) => {
    const durableData =
      data.notification.kind === 'agent_new_request' ||
      data.notification.kind === 'agent_reminder' ||
      data.notification.kind === 'agent_outcome_prompt'
        ? {
            notification: {
              ...data.notification,
              deliveryKey: jobId,
            },
            emailedSeparately: data.email !== undefined,
          }
        : data;
    await notificationsQueue.add(
      NOTIFICATION_JOBS.VIEWING_NOTIFICATION,
      durableData,
      viewingHandoffJobOptions(jobId),
    );
  },
  addViewingReminder: async ({ viewingId, runAtIso }, jobId) => {
    const [current] = await db
      .select({ status: viewings.status })
      .from(viewings)
      .where(eq(viewings.id, viewingId))
      .limit(1);
    if (current?.status !== 'confirmed') return;
    await notificationsQueue.add(
      NOTIFICATION_JOBS.VIEWING_REMINDER,
      { viewingId },
      {
        delay: Math.max(0, Date.parse(runAtIso) - Date.now()),
        ...viewingReminderJobOptions(jobId),
      },
    );
  },
  cancelViewingReminder: async (viewingId) => {
    const job = await notificationsQueue.getJob(`viewing-reminder_${viewingId}`);
    await job?.remove();
  },
  addProcessVideo: async ({ videoId, attemptToken }, jobId) => {
    await mediaQueue.add(
      MEDIA_JOBS.VIDEO_RENDER,
      { videoId, attemptToken },
      {
        jobId,
        removeOnComplete: 1000,
        removeOnFail: 5000,
        attempts: 3,
        backoff: { type: 'exponential', delay: 30_000 },
      },
    );
  },
  addVideoTerminalSettlement: async (data) => {
    await mediaQueue.add(
      MEDIA_JOBS.VIDEO_TERMINAL_SETTLEMENT,
      {
        videoId: data.videoId,
        attemptToken: data.attemptToken,
        errorMessage: data.errorMessage,
      },
      {
        ...VIDEO_TERMINAL_SETTLEMENT_JOB_OPTIONS,
        jobId: `${VIDEO_TERMINAL_SETTLEMENT_QUEUE}_${data.sourceJobId}`,
      },
    );
  },
  addCalendarEventSync: async ({ viewingId }, jobId) => {
    await notificationsQueue.add(
      NOTIFICATION_JOBS.CALENDAR_EVENT_SYNC,
      { viewingId },
      {
        jobId,
        removeOnComplete: 1000,
        removeOnFail: 5000,
        attempts: 5,
        backoff: { type: 'exponential', delay: 15_000 },
      },
    );
  },
});

const outboxPublisher = startOutboxPublisher({
  workerId: `worker-${process.pid}`,
  publishers: outboxPublishers,
});

// ── Worker Heartbeat (3 queues) ───────────────────────────────────────────
async function writeHeartbeat() {
  try {
    const at = new Date().toISOString();
    let queues: Record<string, { oldestWaitingAgeMs: number | null }> = {};
    try {
      const tracked = [
        mediaQueue,
        importsQueue,
        notificationsQueue,
      ] as WaitingAgeQueue[];
      queues = await collectQueueAges(tracked);
    } catch (err) {
      console.error('[worker] queue age collection failed', err);
    }
    queues = mergeQueueActivity(queues, lastActivityMs);
    const payload = serializeHeartbeat(buildHeartbeatPayload(at, queues));
    await connection.set(HEARTBEAT_KEY, payload, 'EX', HEARTBEAT_TTL_S);
  } catch (err) {
    console.error('[worker] heartbeat write failed', err);
  }
}

void writeHeartbeat();
const heartbeatTimer = setInterval(writeHeartbeat, HEARTBEAT_INTERVAL_MS);

// ── Graceful Shutdown ─────────────────────────────────────────────────────
const SHUTDOWN_TIMEOUT_MS = 25 * 60_000;
let shuttingDown = false;

async function settle(step: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    console.error(`[worker] shutdown: ${step} failed`, err);
  }
}

async function closeAll(
  kind: string,
  clients: ClosableClient[],
): Promise<void> {
  const results = await Promise.allSettled(
    clients.map((client) => client.close()),
  );
  results.forEach((result, i) => {
    if (result.status === 'rejected') {
      console.error(
        `[worker] shutdown: ${kind} ${clients[i]?.name ?? i} close failed`,
        result.reason,
      );
    }
  });
}

async function shutdown(signal?: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[worker] shutting down… (${signal ?? 'unknown signal'})`);

  const watchdog = setTimeout(() => {
    console.error(
      `[worker] shutdown timed out after ${SHUTDOWN_TIMEOUT_MS}ms, forcing exit`,
    );
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);

  clearInterval(heartbeatTimer);
  clearInterval(terminalReconcileTimer);
  await settle('settings subscriber quit', () => settingsSubRedis.quit());
  // Its jobs send through the messaging module, so give them a moment to finish
  // first. Bounded: some platforms kill the container after 30s, and buyers
  // still waiting for a reply matter more than a sweep that will be retried.
  await settle('notifications worker', () =>
    Promise.race([
      notificationsWorker.close(),
      new Promise((resolve) => setTimeout(resolve, 5_000)),
    ]),
  );
  await settle('messaging module', () => messaging.stop());
  await settle('outbox publisher', () => outboxPublisher.stop());
  await closeAll('worker', trackedWorkers);
  await closeAll('queue', trackedQueues);
  await settle('redis quit', () => connection.quit());

  clearTimeout(watchdog);
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

console.log(
  `[worker] started — queues=[media:${MEDIA_CONCURRENCY}, imports:${IMPORTS_CONCURRENCY}, notifications:${NOTIFICATIONS_CONCURRENCY}] messaging=${messaging.isEnabled() ? 'enabled' : 'disabled'}`,
);

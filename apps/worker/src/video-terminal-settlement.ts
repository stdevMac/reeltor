/**
 * Durable retry boundary for terminal process-video settlement.
 *
 * BullMQ's `failed` event is only a notification; failures thrown by an async
 * event listener are not retried. The listener therefore persists a PostgreSQL
 * outbox intent for this second job, whose processor owns the atomic failed-
 * status/refund/notification call. Exhausted settlement jobs are re-driven
 * through a fresh durable outbox generation.
 */
import type { JobsOptions } from 'bullmq';
import { createHash } from 'node:crypto';
import { db, insertOutbox, isVideoRendering, jobOutbox, videos } from '@reeltor/db';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  handleVideoTerminalFailure,
  type VideoTerminalFailureInput,
} from './video-terminal-failure.js';
import { MEDIA_JOBS } from './queues.js';

export const VIDEO_TERMINAL_SETTLEMENT_QUEUE =
  'video-terminal-settlement' as const;

export const VIDEO_TERMINAL_SETTLEMENT_JOB_OPTIONS = {
  attempts: 8,
  backoff: { type: 'exponential', delay: 5_000 },
  removeOnComplete: 1_000,
  removeOnFail: 5_000,
} as const satisfies JobsOptions;

export type VideoTerminalSettlementData = {
  videoId: string;
  attemptToken: string;
  errorMessage: string;
};

export type VideoTerminalSettlementRequest = VideoTerminalSettlementData & {
  /** Stable id of the terminal process-video job that emitted the event. */
  sourceJobId: string;
};

type SettlementQueue = {
  add(
    name: 'settle',
    data: VideoTerminalSettlementData,
    opts: JobsOptions,
  ): Promise<unknown>;
};

type SettlementJob = { data: VideoTerminalSettlementData };
type SettleTerminalVideo = (input: VideoTerminalFailureInput) => Promise<void>;

type PersistIntent = (request: VideoTerminalSettlementRequest) => Promise<void>;
type ResolveLegacyAttemptToken = (videoId: string) => Promise<string | null>;

type LegacyAttemptEvidence = {
  attemptToken: string;
  legacyAttemptToken: string | null;
};

type LoadLegacyAttemptEvidence = (
  videoId: string,
) => Promise<LegacyAttemptEvidence[]>;

type FailedProcessVideoJob = {
  id?: string | number | null;
  name?: string;
  data?: { videoId?: unknown; attemptToken?: unknown };
  failedReason?: string;
};

/**
 * Recover the one generation that migration 0079 assigned to a pre-token
 * video. The immutable legacy marker is deliberately compared with the live
 * token: an admin retry rotates only `attemptToken`, permanently fencing every
 * retained tokenless BullMQ job from the newer paid generation.
 */
export async function resolveRetainedLegacyVideoAttemptToken(
  videoId: string,
  deps: { load?: LoadLegacyAttemptEvidence } = {},
): Promise<string | null> {
  const rows = deps.load
    ? await deps.load(videoId)
    : await db
        .select({
          attemptToken: videos.attemptToken,
          legacyAttemptToken: videos.legacyAttemptToken,
        })
        .from(videos)
        .where(eq(videos.id, videoId))
        .limit(1);
  const video = rows[0];
  if (
    !video?.legacyAttemptToken ||
    video.attemptToken !== video.legacyAttemptToken
  ) {
    return null;
  }
  return video.legacyAttemptToken;
}

async function retainedJobAttemptToken(
  videoId: string,
  rawAttemptToken: unknown,
  resolveLegacyAttemptToken: ResolveLegacyAttemptToken,
): Promise<string | null> {
  if (typeof rawAttemptToken === 'string' && rawAttemptToken) {
    return rawAttemptToken;
  }
  // Only an actually absent field is a supported pre-upgrade shape. Malformed
  // non-string values fail closed instead of being upgraded into authority.
  if (rawAttemptToken !== undefined && rawAttemptToken !== null) return null;
  return resolveLegacyAttemptToken(videoId);
}

type FailedProcessVideoQueue = {
  getJobs(
    types: ['failed'],
    start: number,
    end: number,
    asc: boolean,
  ): Promise<FailedProcessVideoJob[]>;
};

type FailedSettlementJob = FailedProcessVideoJob & {
  data?: {
    videoId?: unknown;
    attemptToken?: unknown;
    errorMessage?: unknown;
  };
};

type FailedSettlementQueue = {
  getJobs(
    types: ['failed'],
    start: number,
    end: number,
    asc: boolean,
  ): Promise<FailedSettlementJob[]>;
};

function validRequest(
  request: VideoTerminalSettlementRequest,
): VideoTerminalSettlementRequest {
  if (!request.videoId || !request.attemptToken) {
    throw new Error('terminal settlement requires videoId and attemptToken');
  }
  if (!request.sourceJobId || request.sourceJobId.includes(':')) {
    throw new Error('terminal settlement sourceJobId must be colon-free');
  }
  return request;
}

/**
 * Persist the terminal hand-off in PostgreSQL. Redis publication is owned by
 * the normal job outbox, so a transient Queue.add rejection survives restart.
 */
export async function persistVideoTerminalSettlementIntent(
  rawRequest: VideoTerminalSettlementRequest,
  deps: { persist?: PersistIntent } = {},
): Promise<void> {
  const request = validRequest(rawRequest);
  if (deps.persist) {
    await deps.persist(request);
    return;
  }
  await db.transaction(async (tx) => {
    await insertOutbox(tx, {
      topic: 'video-terminal-settlement',
      // The source job is the durable delivery generation. Initial failed
      // process-video callbacks share one source id; each terminal settlement
      // redrive derives a new deterministic source from the exhausted job.
      dedupeKey: `${VIDEO_TERMINAL_SETTLEMENT_QUEUE}_${request.sourceJobId}`,
      payload: request,
    });
  });
}

/**
 * Restart/reconciliation safety net. BullMQ retains terminal failed jobs; if
 * the process died before its local failed callback persisted the hand-off,
 * this scan reconstructs the same generation-deduped PostgreSQL intent.
 */
export async function reconcileFailedProcessVideoJobs(
  queue: FailedProcessVideoQueue,
  deps: {
    persist?: PersistIntent;
    seen?: Set<string>;
    resolveLegacyAttemptToken?: ResolveLegacyAttemptToken;
  } = {},
): Promise<number> {
  // process-video retains at most 5,000 failed jobs. Read the full retained
  // set: repeatedly scanning only the oldest page would starve newer failures
  // because successfully reconciled BullMQ source jobs intentionally remain.
  const jobs = await queue.getJobs(['failed'], 0, -1, true);
  let recovered = 0;
  for (const job of jobs) {
    // On the consolidated `media` queue, ignore failed jobs belonging to other
    // job types (e.g. `video.terminal-settlement` or `photo.classify`).
    if (job.name !== undefined && job.name !== MEDIA_JOBS.VIDEO_RENDER) {
      continue;
    }
    const videoId = job.data?.videoId;
    const sourceJobId = job.id == null ? '' : String(job.id);
    if (
      typeof videoId !== 'string' ||
      !sourceJobId ||
      sourceJobId.includes(':')
    ) {
      continue;
    }
    const attemptToken = await retainedJobAttemptToken(
      videoId,
      job.data?.attemptToken,
      deps.resolveLegacyAttemptToken ??
        resolveRetainedLegacyVideoAttemptToken,
    );
    if (!attemptToken) continue;
    if (deps.seen?.has(sourceJobId)) continue;
    await persistVideoTerminalSettlementIntent(
      {
        videoId,
        attemptToken,
        errorMessage: job.failedReason || 'process-video terminal failure',
        sourceJobId,
      },
      { persist: deps.persist },
    );
    deps.seen?.add(sourceJobId);
    recovered += 1;
  }
  return recovered;
}

function settlementRedriveSourceJobId(failedJobId: string): string {
  return `redrive_${createHash('sha256').update(failedJobId).digest('hex').slice(0, 32)}`;
}

/**
 * Re-drive settlement jobs that exhausted their local BullMQ attempts. The
 * new source id produces a new outbox row and BullMQ job, while the underlying
 * settlement CAS/refund remains exact-once. Retained failed jobs make this
 * restart-safe even if the local failed event or a prior scan was interrupted.
 */
export async function reconcileFailedVideoTerminalSettlementJobs(
  queue: FailedSettlementQueue,
  deps: {
    persist?: PersistIntent;
    seen?: Set<string>;
    resolveLegacyAttemptToken?: ResolveLegacyAttemptToken;
  } = {},
): Promise<number> {
  const jobs = await queue.getJobs(['failed'], 0, -1, true);
  let recovered = 0;
  for (const job of jobs) {
    // The consolidated `media` queue also retains failed render and photo jobs.
    if (
      job.name !== undefined &&
      job.name !== 'settle' &&
      job.name !== MEDIA_JOBS.VIDEO_TERMINAL_SETTLEMENT
    ) {
      continue;
    }
    const failedJobId = job.id == null ? '' : String(job.id);
    const videoId = job.data?.videoId;
    if (!failedJobId || typeof videoId !== 'string') {
      continue;
    }
    const attemptToken = await retainedJobAttemptToken(
      videoId,
      job.data?.attemptToken,
      deps.resolveLegacyAttemptToken ??
        resolveRetainedLegacyVideoAttemptToken,
    );
    if (!attemptToken) continue;
    if (deps.seen?.has(failedJobId)) continue;
    await persistVideoTerminalSettlementIntent(
      {
        videoId,
        attemptToken,
        errorMessage:
          job.failedReason ||
          (typeof job.data?.errorMessage === 'string'
            ? job.data.errorMessage
            : 'video terminal settlement exhausted'),
        sourceJobId: settlementRedriveSourceJobId(failedJobId),
      },
      { persist: deps.persist },
    );
    deps.seen?.add(failedJobId);
    recovered += 1;
  }
  return recovered;
}

type RenderQueue = {
  getJob(
    id: string,
  ): Promise<{ failedReason?: string; getState(): Promise<string> } | undefined>;
};

const FINISHED_STATES = ['completed', 'failed', 'unknown'];

/**
 * Fail every queued or processing video that no job can finish any more, for
 * example after Redis lost its data. Age is no evidence either way: a render
 * can wait for hours behind others. The outbox is read before the queue because
 * a row is marked published only once its job exists.
 */
export async function failStrandedVideos(
  queue: RenderQueue,
  settle: SettleTerminalVideo = handleVideoTerminalFailure,
): Promise<number> {
  const open = await db
    .select({ id: videos.id, attemptToken: videos.attemptToken })
    .from(videos)
    .where(inArray(videos.status, ['queued', 'processing']))
    .orderBy(videos.createdAt)
    .limit(500);
  if (open.length === 0) return 0;

  const unpublished = await db
    .select({ videoId: sql<string>`${jobOutbox.payload} ->> 'videoId'` })
    .from(jobOutbox)
    .where(
      and(
        eq(jobOutbox.topic, 'process-video'),
        inArray(jobOutbox.status, ['pending', 'publishing']),
      ),
    );
  const waiting = new Set(unpublished.map((row) => row.videoId));

  let failed = 0;
  for (const video of open) {
    if (waiting.has(video.id)) continue;
    // Jobs from before attempt tokens carry the video id alone.
    const jobs = await Promise.all([
      queue.getJob(`process-video_${video.id}_${video.attemptToken}`),
      queue.getJob(`process-video_${video.id}`),
    ]);
    const states = await Promise.all(jobs.map((job) => job?.getState() ?? 'unknown'));
    if (states.some((state) => !FINISHED_STATES.includes(state))) continue;
    // A render goes on and saves its result even when Redis has lost the job.
    if (await isVideoRendering(video.id)) continue;
    await settle({
      videoId: video.id,
      attemptToken: video.attemptToken,
      error: new Error(jobs[0]?.failedReason || 'video render job was lost'),
    });
    failed += 1;
  }
  return failed;
}

/**
 * Enqueue idempotently: replaying the same failed event addresses the same
 * BullMQ job instead of creating two settlement attempts.
 */
export async function enqueueVideoTerminalSettlement(
  queue: SettlementQueue,
  request: VideoTerminalSettlementRequest,
): Promise<void> {
  validRequest(request);
  await queue.add(
    'settle',
    {
      videoId: request.videoId,
      attemptToken: request.attemptToken,
      errorMessage: request.errorMessage,
    },
    {
      ...VIDEO_TERMINAL_SETTLEMENT_JOB_OPTIONS,
      jobId: `${VIDEO_TERMINAL_SETTLEMENT_QUEUE}_${request.sourceJobId}`,
    },
  );
}

/** Pure processor factory so retry semantics can be tested without index.ts. */
export function createVideoTerminalSettlementProcessor(
  settle: SettleTerminalVideo = handleVideoTerminalFailure,
): (job: SettlementJob) => Promise<void> {
  return async (job) => {
    await settle({
      videoId: job.data.videoId,
      attemptToken: job.data.attemptToken,
      error: new Error(job.data.errorMessage),
    });
  };
}

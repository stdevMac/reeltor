/**
 * 3-Queue Worker Architecture — canonical queue names, job names, conservative
 * 2 GB VPS concurrency defaults, and pure job-name routers.
 *
 * Replaces 39 legacy single-purpose queues / 37 BullMQ workers with:
 *   1. `media`         (concurrency 1): video render, settlement, photo classify/touchup, poster, voice
 *   2. `imports`       (concurrency 2): URL scrape, photo download, profile crawl, text parse, enrich, stale-import sweep
 *   3. `notifications` (concurrency 4): emails, viewing reminders/notifications, calendar sync, messaging outbound/escalation, periodic sweeps
 */

export const QUEUE_NAMES = {
  media: 'media',
  imports: 'imports',
  notifications: 'notifications',
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

export const WORKER_CONCURRENCY_DEFAULTS = {
  media: 1,
  imports: 2,
  notifications: 4,
} as const;

export const MEDIA_JOBS = {
  VIDEO_RENDER: 'video.render',
  VIDEO_TERMINAL_SETTLEMENT: 'video.terminal-settlement',
  PHOTO_CLASSIFY: 'photo.classify',
  PHOTO_TOUCHUP: 'photo.touchup',
  MARKETING_POSTER: 'marketing.poster',
  VOICE_SAMPLE: 'voice.sample',
} as const;

export type MediaJobName = (typeof MEDIA_JOBS)[keyof typeof MEDIA_JOBS];

export const IMPORT_JOBS = {
  SCRAPE_URL: 'import.scrape-url',
  DOWNLOAD_PHOTOS: 'import.download-photos',
  EXPAND_BATCH: 'import.expand-batch',
  TEXT_PARSE: 'import.text-parse',
  ENRICH: 'import.enrich',
  STALE_SWEEP: 'sweep.stale-imports',
} as const;

export type ImportJobName = (typeof IMPORT_JOBS)[keyof typeof IMPORT_JOBS];

export const NOTIFICATION_JOBS = {
  EMAIL_VIEWING_REQUEST: 'email.viewing-request',
  EMAIL_ASSISTANT_SUPPORT: 'email.assistant-support',
  VIEWING_REMINDER: 'viewing.reminder',
  VIEWING_NOTIFICATION: 'viewing.notification',
  CALENDAR_EVENT_SYNC: 'calendar.event-sync',
  MESSAGING_OUTBOUND: 'messaging.outbound',
  // Not a kind of MESSAGING_OUTBOUND: a v1.4 worker sends whatever text such a
  // job carries, but fails an unknown job name, which leaves it for a retry.
  MESSAGING_THREAD_RESUME: 'messaging.thread-resume',
  MESSAGING_DEFERRED_ESCALATION: 'messaging.deferred-escalation',
  SWEEP_OWNER_REPORT: 'sweep.owner-report',
  SWEEP_WA_HEALTH_ALARM: 'sweep.wa-health-alarm',
  SWEEP_LEAD_DORMANCY: 'sweep.lead-dormancy',
  SWEEP_LEAD_CLAIM: 'sweep.lead-claim',
  SWEEP_DAILY_BRIEFING: 'sweep.daily-briefing',
  SWEEP_WEEKLY_DIGEST: 'sweep.weekly-digest',
  SWEEP_ESCALATION_REPING: 'sweep.escalation-reping',
  SWEEP_VIEWING_EXPIRY: 'sweep.viewing-expiry',
  SWEEP_VIEWING_OUTCOME: 'sweep.viewing-outcome',
  SWEEP_CALENDAR_SYNC: 'sweep.calendar-sync',
  SWEEP_WEB_CHAT_PURGE: 'sweep.web-chat-purge',
  SWEEP_MARKETING_REMINDER: 'sweep.marketing-reminder',
  SWEEP_DATA_CLEANUP: 'sweep.data-cleanup',
  SWEEP_RETENTION: 'sweep.retention',
  SWEEP_OPS_ALERT: 'sweep.ops-alert',
} as const;

export type NotificationJobName =
  (typeof NOTIFICATION_JOBS)[keyof typeof NOTIFICATION_JOBS];

export interface MinimalRoutableJob<T = unknown> {
  id?: string;
  name: string;
  data: T;
  attemptsMade?: number;
  opts?: { attempts?: number };
  updateData?: (data: T) => Promise<void>;
}

export type JobHandlerMap<Names extends string> = Partial<
  Record<Names, (job: MinimalRoutableJob<any>) => Promise<void>>
>;

/**
 * Create a clean job-name router for one of the 3 consolidated BullMQ queues.
 * Throws a descriptive error on unknown job names so misrouted jobs fail loudly.
 */
export function createJobRouter<Names extends string>(
  queueName: QueueName,
  handlers: JobHandlerMap<Names>,
): (job: MinimalRoutableJob<any>) => Promise<void> {
  return async (job) => {
    const handler = handlers[job.name as Names];
    if (!handler) {
      throw new Error(
        `[${queueName}] unknown job name "${job.name}" (jobId=${job.id ?? 'unknown'})`,
      );
    }
    await handler(job);
  };
}

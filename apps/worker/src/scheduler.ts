/**
 * Unified Cron Scheduler — replaces 15+ separate repeatable BullMQ queues and
 * workers with a single declarative schedule table dispatching jobs onto the
 * consolidated `imports` and `notifications` queues.
 */
import {
  IMPORT_JOBS,
  NOTIFICATION_JOBS,
  type ImportJobName,
  type NotificationJobName,
} from './queues.js';

export interface RepeatableQueueLike {
  upsertJobScheduler(
    schedulerId: string,
    repeatOpts: { every?: number; pattern?: string },
    jobTemplate?: {
      name?: string;
      data?: Record<string, unknown>;
      opts?: {
        removeOnComplete?: number | boolean | { count?: number; age?: number };
        removeOnFail?: number | boolean | { count?: number; age?: number };
      };
    },
  ): Promise<unknown>;
}

export const SCHEDULED_JOB_RETENTION_OPTS = {
  removeOnComplete: 50,
  removeOnFail: 100,
} as const;

export type ScheduleDefinition =
  | {
      id: string;
      queue: 'imports';
      jobName: ImportJobName;
      repeat: { every: number } | { pattern: string };
    }
  | {
      id: string;
      queue: 'notifications';
      jobName: NotificationJobName;
      repeat: { every: number } | { pattern: string };
    };

export const SCHEDULE_DEFINITIONS: readonly ScheduleDefinition[] = [
  // Imports queue
  {
    id: 'stale-import-sweep-15min',
    queue: 'imports',
    jobName: IMPORT_JOBS.STALE_SWEEP,
    repeat: { every: 15 * 60 * 1000 },
  },
  // Notifications queue
  {
    id: 'owner-report-hourly',
    queue: 'notifications',
    jobName: NOTIFICATION_JOBS.SWEEP_OWNER_REPORT,
    repeat: { pattern: '10 * * * *' },
  },
  {
    id: 'wa-health-alarm-15min',
    queue: 'notifications',
    jobName: NOTIFICATION_JOBS.SWEEP_WA_HEALTH_ALARM,
    repeat: { every: 15 * 60 * 1000 },
  },
  {
    id: 'lead-dormancy-hourly',
    queue: 'notifications',
    jobName: NOTIFICATION_JOBS.SWEEP_LEAD_DORMANCY,
    repeat: { pattern: '20 * * * *' },
  },
  {
    id: 'lead-claim-5min',
    queue: 'notifications',
    jobName: NOTIFICATION_JOBS.SWEEP_LEAD_CLAIM,
    repeat: { every: 5 * 60 * 1000 },
  },
  {
    id: 'daily-briefing-hourly',
    queue: 'notifications',
    jobName: NOTIFICATION_JOBS.SWEEP_DAILY_BRIEFING,
    repeat: { pattern: '0 * * * *' },
  },
  {
    id: 'weekly-digest-hourly',
    queue: 'notifications',
    jobName: NOTIFICATION_JOBS.SWEEP_WEEKLY_DIGEST,
    repeat: { pattern: '5 * * * *' },
  },
  {
    id: 'escalation-reping-30min',
    queue: 'notifications',
    jobName: NOTIFICATION_JOBS.SWEEP_ESCALATION_REPING,
    repeat: { every: 30 * 60 * 1000 },
  },
  {
    id: 'viewing-sweep-5min',
    queue: 'notifications',
    jobName: NOTIFICATION_JOBS.SWEEP_VIEWING_EXPIRY,
    repeat: { every: 5 * 60 * 1000 },
  },
  {
    id: 'viewing-outcome-15min',
    queue: 'notifications',
    jobName: NOTIFICATION_JOBS.SWEEP_VIEWING_OUTCOME,
    repeat: { every: 15 * 60 * 1000 },
  },
  {
    id: 'calendar-sync-15min',
    queue: 'notifications',
    jobName: NOTIFICATION_JOBS.SWEEP_CALENDAR_SYNC,
    repeat: { every: 15 * 60 * 1000 },
  },
  {
    id: 'web-chat-purge-daily',
    queue: 'notifications',
    jobName: NOTIFICATION_JOBS.SWEEP_WEB_CHAT_PURGE,
    repeat: { pattern: '0 4 * * *' },
  },
  {
    id: 'marketing-reminder-sweep-15min',
    queue: 'notifications',
    jobName: NOTIFICATION_JOBS.SWEEP_MARKETING_REMINDER,
    repeat: { every: 15 * 60 * 1000 },
  },
  {
    id: 'data-cleanup-sweep-1min',
    queue: 'notifications',
    jobName: NOTIFICATION_JOBS.SWEEP_DATA_CLEANUP,
    repeat: { every: 60 * 1000 },
  },
  {
    id: 'retention-sweep-daily',
    queue: 'notifications',
    jobName: NOTIFICATION_JOBS.SWEEP_RETENTION,
    repeat: { pattern: '0 5 * * *' },
  },
  {
    id: 'ops-alert-sweep-5min',
    queue: 'notifications',
    jobName: NOTIFICATION_JOBS.SWEEP_OPS_ALERT,
    repeat: { every: 5 * 60 * 1000 },
  },
] as const;

export async function registerSchedules(queues: {
  importsQueue: RepeatableQueueLike;
  notificationsQueue: RepeatableQueueLike;
}): Promise<number> {
  for (const def of SCHEDULE_DEFINITIONS) {
    const target =
      def.queue === 'imports' ? queues.importsQueue : queues.notificationsQueue;
    await target.upsertJobScheduler(def.id, def.repeat, {
      name: def.jobName,
      data: {},
      opts: { ...SCHEDULED_JOB_RETENTION_OPTS },
    });
  }
  return SCHEDULE_DEFINITIONS.length;
}

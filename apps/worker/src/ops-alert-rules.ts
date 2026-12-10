import type { OpsAlertArgs } from './ops-alert.js';

/**
 * Pure evaluation of the operator alert rules. Everything here is a function of
 * a snapshot, so the thresholds are testable without Redis, Postgres or Docker.
 *
 * Deliberately NOT re-implementing wedge DETECTION: the same "old waiter AND no
 * recent activity" definition used by the Docker healthcheck
 * (apps/worker/src/heartbeat-health.mjs) is reused here so the alert and the
 * restart agree about what wedged means.
 */

export interface QueueSnapshot {
  oldestWaitingAgeMs: number | null;
  lastActivityAt?: string | null;
}

export interface OpsSnapshot {
  now: number;
  workerHeartbeat: { at: string; queues: Record<string, QueueSnapshot> } | null;
  waRunnerHeartbeatAt: string | null;
  /** When explicitly false, external messaging is disabled so missing messaging heartbeat is expected. */
  messagingEnabled?: boolean;
  backupHeartbeat: { at: string; offsite: boolean } | null;
  videosLast24h: { total: number; failed: number };
  importsLast24h: { source: string; total: number; failed: number }[];
  whatsappSessions: { userId: string; connected: boolean; lastInboundAt: string | null }[];
}

/** Heartbeats are written every 15s with a 45s window; 2 min is a real stall. */
export const HEARTBEAT_STALE_MS = 120_000;
/** Matches MAX_VIDEO_WAITING_AGE_MS in apps/worker/src/heartbeat.ts. */
export const QUEUE_WEDGED_MS = 30 * 60_000;
const MIN_VIDEO_SAMPLE = 8;
const MIN_IMPORT_SAMPLE = 8;

function numberEnv(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

function ageMs(now: number, iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? now - t : null;
}

function hours(ms: number): string {
  return `${(ms / 3_600_000).toFixed(1)}h`;
}

export function evaluateOpsRules(s: OpsSnapshot): OpsAlertArgs[] {
  const out: OpsAlertArgs[] = [];

  // 1. Process liveness.
  const workerAge = ageMs(s.now, s.workerHeartbeat?.at ?? null);
  if (workerAge == null || workerAge > HEARTBEAT_STALE_MS) {
    out.push({
      rule: 'worker_heartbeat_stale',
      severity: 'critical',
      subject: 'worker',
      detail:
        workerAge == null
          ? 'no worker heartbeat in Redis: the worker is down or cannot reach Redis'
          : `worker heartbeat is ${Math.round(workerAge / 1000)}s old (threshold ${HEARTBEAT_STALE_MS / 1000}s)`,
    });
  }
  if (s.messagingEnabled !== false) {
    const waAge = ageMs(s.now, s.waRunnerHeartbeatAt);
    if (waAge == null || waAge > HEARTBEAT_STALE_MS) {
      out.push({
        rule: 'wa_runner_heartbeat_stale',
        severity: 'critical',
        subject: 'wa-runner',
        detail:
          waAge == null
            ? 'no messaging heartbeat: inbound external messages are being backlogged, not handled'
            : `messaging heartbeat is ${Math.round(waAge / 1000)}s old`,
      });
    }
  }

  // 2. Wedged queues (old waiter AND no recent activity).
  for (const [name, q] of Object.entries(s.workerHeartbeat?.queues ?? {})) {
    const waiting = q.oldestWaitingAgeMs;
    if (waiting == null || waiting <= QUEUE_WEDGED_MS) continue;
    const activityAge = ageMs(s.now, q.lastActivityAt ?? null);
    const noRecentActivity = activityAge == null || activityAge > QUEUE_WEDGED_MS;
    if (!noRecentActivity) continue;
    out.push({
      rule: 'queue_wedged',
      severity: 'critical',
      subject: name,
      detail: `oldest waiting job is ${hours(waiting)} old and no job has completed or failed on this queue in ${activityAge == null ? 'this process lifetime' : hours(activityAge)}`,
    });
  }

  // 3. Backups.
  const maxBackupAgeMs = numberEnv('OPS_ALERT_BACKUP_MAX_AGE_HOURS', 30) * 3_600_000;
  const backupAge = ageMs(s.now, s.backupHeartbeat?.at ?? null);
  if (backupAge == null || backupAge > maxBackupAgeMs) {
    out.push({
      rule: 'backup_stale',
      severity: 'critical',
      subject: 'postgres',
      detail:
        backupAge == null
          ? 'no verified backup heartbeat: the backups container has not completed a cycle'
          : `newest verified backup is ${hours(backupAge)} old (threshold ${hours(maxBackupAgeMs)})`,
    });
  } else if (s.backupHeartbeat && !s.backupHeartbeat.offsite) {
    out.push({
      rule: 'backup_stale',
      severity: 'critical',
      subject: 'postgres',
      detail:
        'the newest backup is local-only: it lives on the same box as the database, so losing the box loses the customers and the backups together',
    });
  }

  // 4. Video failure spike.
  const videoRate = numberEnv('OPS_ALERT_VIDEO_FAILURE_RATE', 0.35);
  if (s.videosLast24h.total >= MIN_VIDEO_SAMPLE) {
    const rate = s.videosLast24h.failed / s.videosLast24h.total;
    if (rate > videoRate) {
      out.push({
        rule: 'video_failure_spike',
        severity: 'critical',
        subject: 'process-video',
        detail: `${s.videosLast24h.failed}/${s.videosLast24h.total} video jobs failed in the last 24h (${Math.round(rate * 100)}%, threshold ${Math.round(videoRate * 100)}%)`,
      });
    }
  }

  // 5. Per-portal import health.
  for (const p of s.importsLast24h) {
    if (p.total < MIN_IMPORT_SAMPLE) continue;
    const rate = p.failed / p.total;
    if (rate > 0.5) {
      out.push({
        rule: 'import_failure_spike',
        severity: 'warning',
        subject: p.source,
        detail: `${p.failed}/${p.total} imports from ${p.source} failed in the last 24h. A portal redesign silently turns every import into a failure email.`,
      });
    }
  }

  // 6. WhatsApp inbound stall: connected but silent means a paused webhook.
  const stallMs = numberEnv('OPS_ALERT_WA_INBOUND_STALL_HOURS', 24) * 3_600_000;
  for (const session of s.whatsappSessions) {
    if (!session.connected) continue;
    const inboundAge = ageMs(s.now, session.lastInboundAt);
    if (inboundAge == null || inboundAge > stallMs) {
      out.push({
        rule: 'whatsapp_inbound_stall',
        severity: 'warning',
        subject: session.userId,
        detail:
          inboundAge == null
            ? 'a connected WhatsApp number has never received an inbound. Check the Kapso webhook registration.'
            : `a connected WhatsApp number has received no inbound for ${hours(inboundAge)}. Kapso auto-pauses a webhook after a short burst of 5xx; check and re-register.`,
      });
    }
  }

  return out;
}

/**
 * Pure summary of platform health for the admin ops page. Same thresholds as
 * apps/worker/src/ops-alert-rules.ts so the panel and the alert never disagree.
 */

export type HealthState = 'ok' | 'warn' | 'down';

export interface HealthRow {
  key: 'worker' | 'wa-runner' | 'backup' | 'queues' | 'release';
  label: string;
  state: HealthState;
  detail: string;
  /**
   * Only meaningful on the 'backup' row: tri-state from the backup
   * heartbeat's `redis_included` field (docker/backup.sh round-3+). `null`
   * covers both "no heartbeat" and "old-format heartbeat missing the field"
   * — the admin page must render nothing for those, not a false negative.
   */
  backupRedisIncluded?: boolean | null;
}

export interface PlatformHealthInput {
  now: number;
  workerHeartbeatAt: string | null;
  waRunnerHeartbeatAt: string | null;
  /** False when no external channel is configured, so no runner is expected. */
  messagingEnabled?: boolean;
  /** False when no daily backup runs, so an old one is no outage. */
  backupScheduled?: boolean;
  backup: {
    at: string;
    offsite: boolean;
    redisIncluded?: boolean | null;
    /** Raw `redis_status` from the heartbeat; see REDIS_STATUS_NOT_APPLICABLE. */
    redisStatus?: string | null;
  } | null;
  queues: Record<string, { oldestWaitingAgeMs: number | null; lastActivityAt?: string | null }>;
  /** Commit SHA or version of the running release, when the deploy sets one. */
  release: string | null;
}

/**
 * `redis_status` values where `redis_included:false` means "there was nothing
 * to include", not "the Redis archive failed". docker/backup.sh reports
 * status="absent" when BACKUP_REDIS_DATA_DIR is not mounted — the deliberate
 * production steady state (docker-compose.prod.yml mounts only the backups
 * volume into the backups service), so grading it would pin this row amber
 * forever on a perfectly healthy offsite backup. `tar-missing` is deliberately
 * excluded: Redis data IS mounted there and silently unbacked.
 * Mirrors NON_ACTIONABLE_REDIS_STATUSES in apps/worker/src/ops-alert-sweep.ts.
 */
const REDIS_STATUS_NOT_APPLICABLE = new Set(['absent']);

const HEARTBEAT_STALE_MS = 120_000;
const QUEUE_WEDGED_MS = 30 * 60_000;
const BACKUP_MAX_AGE_MS = 30 * 3_600_000;

function age(now: number, iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? now - t : null;
}

function mins(ms: number): string {
  return `${Math.round(ms / 60_000)} min`;
}

export function summarizePlatformHealth(input: PlatformHealthInput): {
  overall: HealthState;
  rows: HealthRow[];
} {
  const rows: HealthRow[] = [];

  for (const [key, label, iso] of [
    ['worker', 'Worker', input.workerHeartbeatAt],
    ['wa-runner', 'WhatsApp runner', input.waRunnerHeartbeatAt],
  ] as const) {
    if (key === 'wa-runner' && input.messagingEnabled === false) {
      rows.push({ key, label, state: 'ok', detail: 'not enabled' });
      continue;
    }
    const a = age(input.now, iso);
    rows.push({
      key,
      label,
      state: a == null || a > HEARTBEAT_STALE_MS ? 'down' : 'ok',
      detail: a == null ? 'no heartbeat' : `heartbeat ${Math.round(a / 1000)}s ago`,
    });
  }

  const backupAge = age(input.now, input.backup?.at ?? null);
  const backupRedisIncluded = REDIS_STATUS_NOT_APPLICABLE.has(input.backup?.redisStatus ?? '')
    ? null
    : (input.backup?.redisIncluded ?? null);
  const backupOld = backupAge != null && backupAge > BACKUP_MAX_AGE_MS;
  const unscheduled = input.backupScheduled === false;
  rows.push({
    key: 'backup',
    label: 'Backups',
    // Nothing reported is a warning, not an outage: the backup profile may be
    // off because the hosting platform takes the backups.
    // A missing/absent redis_included (old-format heartbeat) must not
    // downgrade an otherwise-ok backup — only an explicit false does.
    state:
      backupOld && !unscheduled
        ? 'down'
        : !unscheduled && input.backup?.offsite && backupRedisIncluded !== false
          ? 'ok'
          : 'warn',
    detail:
      backupAge == null
        ? 'no backup reported'
        : `${mins(backupAge)} ago, ${
            unscheduled
              ? 'no daily backup'
              : input.backup?.offsite
                ? 'off-site copies working'
                : 'local only'
          }`,
    backupRedisIncluded,
  });

  const wedged = Object.entries(input.queues).filter(([, q]) => {
    if (q.oldestWaitingAgeMs == null || q.oldestWaitingAgeMs <= QUEUE_WEDGED_MS) return false;
    const activityAge = age(input.now, q.lastActivityAt ?? null);
    return activityAge == null || activityAge > QUEUE_WEDGED_MS;
  });
  rows.push({
    key: 'queues',
    label: 'Queues',
    state: wedged.length > 0 ? 'down' : 'ok',
    detail:
      wedged.length > 0
        ? `wedged: ${wedged.map(([n]) => n).join(', ')}`
        : `${Object.keys(input.queues).length} tracked, none wedged`,
  });

  rows.push({
    key: 'release',
    label: 'Release',
    state: 'ok',
    detail: input.release ?? 'not reported',
  });

  const overall: HealthState = rows.some((r) => r.state === 'down')
    ? 'down'
    : rows.some((r) => r.state === 'warn')
      ? 'warn'
      : 'ok';
  return { overall, rows };
}

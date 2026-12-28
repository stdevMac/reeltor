import type IORedis from 'ioredis';
import {
  isBackupScheduled,
  queryImportHealth,
  queryVideoOutcomes,
  queryWhatsappInboundFreshness,
  readBackupHeartbeat,
} from '@reeltor/db';
import { loadEffectiveMessagingConfig } from './messaging/runtime.js';
import { opsAlert, opsAlertRecipients } from './ops-alert.js';
import { evaluateOpsRules, type OpsSnapshot } from './ops-alert-rules.js';
import type { OpsAlertArgs } from './ops-alert.js';

const WORKER_HEARTBEAT_KEY = 'reeltor:worker:heartbeat';
const WA_HEARTBEAT_KEY = 'reeltor:wa-runner:heartbeat';

function parseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    return null;
  }
}

function heartbeatAt(raw: string | null): string | null {
  if (!raw) return null;
  const parsed = parseJson<{ at?: string }>(raw);
  if (parsed) return typeof parsed.at === 'string' ? parsed.at : null;
  return raw.trim();
}

interface BackupHeartbeatRaw {
  at?: string;
  offsite?: boolean;
  redis_included?: boolean;
  redis_status?: string;
}

/**
 * Tri-state read of the backup heartbeat's `redis_included` field (round-3
 * docker/backup.sh, see the .complete marker contract there). `included` is
 * `null` both when there is no backup heartbeat at all and when the heartbeat
 * predates the field (old format) — either way callers must stay silent;
 * only an explicit `false` is actionable.
 */
export interface BackupRedisState {
  included: boolean | null;
  status: string | null;
}

/** Pure parse, independent of collectOpsSnapshot's Postgres/Redis calls so it
 *  is unit-testable without either. */
export function deriveBackupRedisState(backupRaw: string | null): BackupRedisState {
  const parsed = parseJson<BackupHeartbeatRaw>(backupRaw);
  return {
    included: typeof parsed?.redis_included === 'boolean' ? parsed.redis_included : null,
    status: typeof parsed?.redis_status === 'string' ? parsed.redis_status : null,
  };
}

/**
 * `redis_status` values where `redis_included:false` means "there was nothing
 * to include", NOT "the Redis archive failed".
 *
 * docker/backup.sh emits included=false + status="absent" when
 * BACKUP_REDIS_DATA_DIR is not mounted, and that is the deliberate steady state
 * in production: docker-compose.prod.yml gives the `backups` service only the
 * `backups` volume, so every single cycle reports "absent". Alerting on it
 * would email ADMIN_EMAILS ~4x/day forever (6h dedupe TTL) about a perfectly
 * healthy offsite backup — alarm fatigue on the one rule that must be trusted
 * when the Postgres `backup_stale` CRITICAL really fires.
 *
 * `tar-missing` is deliberately NOT here: Redis data IS mounted there and is
 * silently not being backed up, which a human must fix.
 * Mirrors REDIS_STATUS_NOT_APPLICABLE in apps/web/src/lib/platform-health.ts.
 */
const NON_ACTIONABLE_REDIS_STATUSES = new Set(['absent']);

/**
 * Grades `redis_included === false` as a WARNING, never at the same severity
 * as a missing/stale Postgres backup (that stays 'backup_stale' critical in
 * ops-alert-rules.ts). Reuses the 'backup_stale' rule id with a distinct
 * `subject` ('redis' vs 'postgres') so it dedupes independently and needs no
 * change to the OpsAlertRule union.
 */
export function evaluateBackupRedisAlert(state: BackupRedisState): OpsAlertArgs | null {
  if (state.included !== false) return null;
  if (state.status != null && NON_ACTIONABLE_REDIS_STATUSES.has(state.status)) return null;
  return {
    rule: 'backup_stale',
    severity: 'warning',
    subject: 'redis',
    detail:
      `the newest backup completed without the Redis archive (BullMQ queues + WhatsApp session state)` +
      `${state.status ? ` — redis_status=${state.status}` : ''}. The Postgres dump is safe and durable; ` +
      `a restore from this cycle would just be missing queue and WhatsApp session state. Redis is ` +
      `best-effort by design, but a repeated failure needs a human.`,
  };
}

/** OpsSnapshot plus the redis-archive tri-state, which ops-alert-rules.ts
 *  (not owned here) does not know about — graded separately in this file via
 *  evaluateBackupRedisAlert. */
export interface OpsSnapshotWithBackupRedis extends OpsSnapshot {
  backupRedis: BackupRedisState;
}

export async function collectOpsSnapshot(redis: IORedis): Promise<OpsSnapshotWithBackupRedis> {
  const [workerRaw, waRaw, backupRaw] = await Promise.all([
    redis.get(WORKER_HEARTBEAT_KEY),
    redis.get(WA_HEARTBEAT_KEY),
    // Written by the backup container, which reaches Postgres but not Redis.
    readBackupHeartbeat(),
  ]);
  const workerParsed = parseJson<OpsSnapshot['workerHeartbeat']>(workerRaw);
  const backupParsed = parseJson<BackupHeartbeatRaw>(backupRaw);
  const backupRedis = deriveBackupRedisState(backupRaw);
  const [videosLast24h, importsLast24h, waSessions] = await Promise.all([
    queryVideoOutcomes(),
    queryImportHealth(),
    queryWhatsappInboundFreshness(),
  ]);
  return {
    now: Date.now(),
    workerHeartbeat: workerParsed ?? null,
    waRunnerHeartbeatAt: heartbeatAt(waRaw),
    // Channels can be switched on from Settings, so the env alone is not enough.
    messagingEnabled: (await loadEffectiveMessagingConfig())
      .externalMessagingEnabled,
    backupScheduled: isBackupScheduled(),
    backupHeartbeat:
      backupParsed?.at != null
        ? { at: backupParsed.at, offsite: backupParsed.offsite === true }
        : null,
    backupRedis,
    videosLast24h,
    importsLast24h,
    whatsappSessions: waSessions.map((s) => ({
      userId: s.userId,
      connected: s.connected,
      lastInboundAt: s.lastInboundAt?.toISOString() ?? null,
    })),
  };
}

/**
 * One sweep: gather, evaluate, alert. Best-effort throughout — an alerting
 * failure must never take the worker with it.
 */
export async function runOpsAlertSweep(redis: IORedis): Promise<number> {
  let alerts: ReturnType<typeof evaluateOpsRules> = [];
  try {
    const snapshot = await collectOpsSnapshot(redis);
    alerts = evaluateOpsRules(snapshot);
    const redisAlert = evaluateBackupRedisAlert(snapshot.backupRedis);
    if (redisAlert) alerts.push(redisAlert);
  } catch (err) {
    console.error('[ops-alert] snapshot failed', err);
    return 0;
  }
  const recipients = opsAlertRecipients();
  const ttl = Number(process.env.OPS_ALERT_DEDUPE_SECONDS ?? '21600');
  let sent = 0;
  for (const alert of alerts) {
    const result = await opsAlert(alert, {
      redis: redis as unknown as Parameters<typeof opsAlert>[1]['redis'],
      recipients,
      dedupeTtlSeconds: Number.isFinite(ttl) && ttl > 0 ? ttl : undefined,
    });
    if (result.sent) sent += 1;
  }
  return sent;
}

/**
 * Pure heartbeat evaluation shared by Docker healthcheck.mjs and unit tests.
 *
 * Accepts:
 *  - legacy bare ISO timestamp string
 *  - JSON { at: string, queues?: { "process-video"?: {
 *      oldestWaitingAgeMs?: number|null, lastActivityAt?: string|null } } }
 *
 * Fails when:
 *  - heartbeat missing / unparseable / older than maxAgeMs
 *  - process-video is WEDGED: oldest waiting job exceeds maxVideoWaitMs AND
 *    there has been no job activity (completed/failed) within the same window.
 *    A genuine deep backlog (arrivals > render throughput; ~8-min renders)
 *    legitimately ages the oldest waiter past the threshold while the worker is
 *    healthily finishing jobs — restarting it there is a false positive. When
 *    lastActivityAt is absent (legacy payload / no activity recorded yet) we
 *    fall back to the prior absolute-age behavior so old payloads never regress.
 */

export const DEFAULT_MAX_VIDEO_WAITING_AGE_MS = 30 * 60 * 1000;
export const VIDEO_QUEUE_NAME = 'process-video';

/**
 * @param {string | null | undefined} raw
 * @param {{ now?: number, maxAgeMs?: number, maxVideoWaitMs?: number }} [opts]
 * @returns {{ ok: true, at: string, ageMs: number, oldestVideoWaitMs: number | null }
 *   | { ok: false, reason: string }}
 */
export function evaluateWorkerHeartbeat(raw, opts = {}) {
  const now = opts.now ?? Date.now();
  const maxAgeMs = opts.maxAgeMs ?? 45_000;
  const maxVideoWaitMs = opts.maxVideoWaitMs ?? DEFAULT_MAX_VIDEO_WAITING_AGE_MS;

  if (raw == null || raw === '') {
    return { ok: false, reason: 'stale or missing heartbeat' };
  }

  let at = null;
  /** @type {number | null} */
  let oldestVideoWaitMs = null;
  /** @type {number | null} */
  let videoLastActivityMs = null;

  const trimmed = String(raw).trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed?.at === 'string') {
        at = parsed.at;
      }
      const video =
        parsed?.queues?.media ?? parsed?.queues?.[VIDEO_QUEUE_NAME];
      if (
        video &&
        typeof video.oldestWaitingAgeMs === 'number' &&
        Number.isFinite(video.oldestWaitingAgeMs)
      ) {
        oldestVideoWaitMs = video.oldestWaitingAgeMs;
      }
      if (video && typeof video.lastActivityAt === 'string') {
        const parsedActivity = Date.parse(video.lastActivityAt);
        if (Number.isFinite(parsedActivity)) videoLastActivityMs = parsedActivity;
      }
    } catch {
      return { ok: false, reason: 'stale or missing heartbeat (invalid json)' };
    }
  } else {
    at = trimmed;
  }

  if (!at) {
    return { ok: false, reason: 'stale or missing heartbeat' };
  }

  const ageMs = now - Date.parse(at);
  if (!Number.isFinite(ageMs) || ageMs > maxAgeMs) {
    return { ok: false, reason: `stale or missing heartbeat (ageMs=${ageMs})` };
  }

  if (
    oldestVideoWaitMs != null &&
    Number.isFinite(oldestVideoWaitMs) &&
    oldestVideoWaitMs > maxVideoWaitMs
  ) {
    // Old waiter alone is not wedged. When we know the last activity, a job
    // completed/failed within the window means the worker is draining a healthy
    // backlog — stay green. Only fail when there is NO activity in the window
    // (or when we have no activity signal at all — legacy absolute-age fallback).
    const activityAgeMs =
      videoLastActivityMs != null ? now - videoLastActivityMs : null;
    const noRecentActivity =
      activityAgeMs == null || activityAgeMs > maxVideoWaitMs;
    if (noRecentActivity) {
      const detail =
        activityAgeMs == null
          ? 'no recent activity'
          : `no activity for ${activityAgeMs}ms`;
      return {
        ok: false,
        reason: `process-video wedged: oldest waiter ${oldestVideoWaitMs}ms exceeds ${maxVideoWaitMs}ms and ${detail}`,
      };
    }
  }

  return { ok: true, at, ageMs, oldestVideoWaitMs };
}

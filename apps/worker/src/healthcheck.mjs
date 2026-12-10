import IORedis from 'ioredis';
import { evaluateWorkerHeartbeat } from './heartbeat-health.mjs';

const key = process.argv[2];
const maxAgeMs = Number(process.argv[3] ?? 45_000);
// Optional 4th arg: max age (ms) of the oldest waiting process-video job.
// Default 30 min — a fresh heartbeat with a wedged video queue is still unhealthy.
const maxVideoWaitMs = Number(process.argv[4] ?? 30 * 60 * 1000);

if (!key || !Number.isFinite(maxAgeMs) || maxAgeMs <= 0) {
  console.error(
    '[healthcheck] usage: node src/healthcheck.mjs <redis-key> <max-age-ms> [max-video-wait-ms]',
  );
  process.exit(1);
}

const redis = new IORedis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
  connectTimeout: 2_000,
  commandTimeout: 2_000,
  enableOfflineQueue: false,
  lazyConnect: true,
  maxRetriesPerRequest: 1,
});

try {
  await redis.connect();
  const raw = await redis.get(key);
  const result = evaluateWorkerHeartbeat(raw, {
    now: Date.now(),
    maxAgeMs,
    maxVideoWaitMs: Number.isFinite(maxVideoWaitMs) && maxVideoWaitMs > 0
      ? maxVideoWaitMs
      : 30 * 60 * 1000,
  });
  if (!result.ok) {
    throw new Error(result.reason);
  }
  process.exit(0);
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[healthcheck] ${message}`);
  process.exit(1);
} finally {
  redis.disconnect();
}

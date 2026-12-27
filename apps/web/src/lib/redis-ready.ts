import type IORedis from 'ioredis';

/**
 * Wait for a fail-fast client (`enableOfflineQueue: false`) to finish its first
 * connect. Without this the first command after boot rejects immediately,
 * because it is issued while the socket is still opening.
 */
export async function waitForRedisReady(
  redis: IORedis,
  timeoutMs = 1000,
): Promise<void> {
  if (redis.status === 'ready') return;
  if (redis.status !== 'connecting' && redis.status !== 'wait' && redis.status !== 'connect') {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('redis connect timeout'));
    }, timeoutMs);
    const onReady = () => {
      cleanup();
      resolve();
    };
    const onErr = (err?: Error) => {
      cleanup();
      reject(err ?? new Error('redis connection closed'));
    };
    const cleanup = () => {
      clearTimeout(timer);
      redis.off('ready', onReady);
      redis.off('error', onErr);
      redis.off('close', onErr);
    };
    redis.once('ready', onReady);
    redis.once('error', onErr);
    redis.once('close', onErr);
  });
}

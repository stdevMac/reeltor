import postgres from 'postgres';
import { sql } from 'drizzle-orm';
import { db } from './client';

const lockKey = (videoId: string) => `video-render:${videoId}`;

/**
 * Hold a sign of life for a render that does not depend on Redis. A session
 * lock works for any number of workers and goes away with a crashed one. It has
 * its own connection because a render can last minutes, and it is shared so
 * that a redelivered job never waits for the first run.
 */
export async function withVideoRenderLock<T>(videoId: string, work: () => Promise<T>): Promise<T> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  // The driver closes connections after 30 to 60 minutes; a render can take longer.
  const connection = postgres(url, { max: 1, max_lifetime: null, idle_timeout: 0 });
  try {
    await connection`SELECT pg_advisory_lock_shared(hashtextextended(${lockKey(videoId)}, 0))`;
    return await work();
  } finally {
    // Closing the session releases the lock.
    await connection.end({ timeout: 5 }).catch(() => {});
  }
}

export async function isVideoRendering(videoId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const rows = await tx.execute<{ free: boolean }>(
      sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${lockKey(videoId)}, 0)) AS free`,
    );
    return !rows[0]?.free;
  });
}

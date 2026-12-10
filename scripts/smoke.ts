// Smoke test for the wiring without burning Veo credits.
// Inserts a fake user with credits and a queued video; you then start the worker
// in a separate terminal and watch the job_steps table — it will fail at the
// first external API call (which is the point — we're not paying real money to
// validate the wiring).
//
// Run with:
//   DATABASE_URL=postgres://reeltor:reeltor@localhost:5433/reeltor \
//     pnpm -F @reeltor/db tsx ../../scripts/smoke.ts
//
// Or from saas/:
//   DATABASE_URL=... pnpm tsx scripts/smoke.ts

import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { db, users, videos, grant, spend } from '../packages/db/src';

async function main() {
  const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
  const connection = new IORedis(redisUrl, { maxRetriesPerRequest: null });
  const queue = new Queue<{ videoId: string }>('process-video', { connection });

  const [u] = await db
    .insert(users)
    .values({
      clerkId: `smoke_${Math.random().toString(36).slice(2)}`,
      email: 'smoke@example.com',
    })
    .returning();
  if (!u) throw new Error('seed user failed');
  await grant(u.id, 5, 'monthly_grant');
  const [v] = await db
    .insert(videos)
    .values({
      userId: u.id,
      inputType: 'upload',
      sourcePhotos: ['photos/seed1.jpg', 'photos/seed2.jpg', 'photos/seed3.jpg'],
      listingMeta: {
        address: 'Smoke Test Address 123',
        price: 'USD 100,000',
        beds: 2,
        baths: 1,
      },
    })
    .returning();
  if (!v) throw new Error('seed video failed');
  await spend(u.id, v.id);
  await queue.add(
    'process',
    { videoId: v.id },
    { jobId: v.id, removeOnComplete: 1000, removeOnFail: 5000 },
  );
  console.log('Seeded + enqueued video:', v.id);
  console.log('User id:', u.id);
  console.log();
  console.log('Now run `pnpm worker` and tail logs.');
  console.log('Inspect job_steps via `pnpm db:studio`.');
  await queue.close();
  await connection.quit();
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });

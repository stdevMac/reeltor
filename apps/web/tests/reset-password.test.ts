/** Password reset against a real database and Redis. */
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, afterEach, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import IORedis from 'ioredis';
import { accounts, db, users, verifyPassword } from '@reeltor/db';
import { POST } from '@/app/api/auth/reset-password/route';

const redis = new IORedis(process.env.REDIS_URL ?? 'redis://localhost:6379');
const PASSWORD = 'CorrectHorseBattery99!';

async function seed(emailVerified: Date | null) {
  const [user] = await db
    .insert(users)
    .values({ email: `${randomUUID()}@example.test`, emailVerified })
    .returning();
  await db.insert(accounts).values({
    userId: user!.id,
    type: 'oauth',
    provider: 'google',
    providerAccountId: randomUUID(),
  });
  return user!;
}

async function reset(user: typeof users.$inferSelect, token = randomUUID().repeat(2)) {
  const hash = createHash('sha256').update(token).digest('hex');
  await redis.set(`reeltor:pw-reset:${hash}`, `${user.id}:${user.sessionVersion}`, 'EX', 60);
  return post(token);
}

function post(token: string) {
  return POST(
    new Request('https://example.test', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': randomUUID() },
      body: JSON.stringify({ token, password: PASSWORD }),
    }),
  );
}

afterEach(async () => {
  await db.delete(users);
});
afterAll(() => redis.quit());

it('takes each link once, and none from before the last password change', async () => {
  const user = await seed(null);
  const token = randomUUID().repeat(2);
  expect((await reset(user, token)).status).toBe(200);
  expect((await post(token)).status).toBe(400);
  expect((await reset(user)).status).toBe(400);
});

it('drops logins linked before the mailbox was proven', async () => {
  const user = await seed(null);
  expect((await reset(user)).status).toBe(200);
  const [after] = await db.select().from(users).where(eq(users.id, user.id));
  expect(after!.emailVerified).toBeInstanceOf(Date);
  expect(after!.sessionVersion).toBe(user.sessionVersion + 1);
  expect(await verifyPassword(PASSWORD, after!.passwordHash!)).toBe(true);
  expect(await db.select().from(accounts)).toHaveLength(0);
});

it('keeps the Google login of a verified owner', async () => {
  const user = await seed(new Date());
  expect((await reset(user)).status).toBe(200);
  expect(await db.select().from(accounts)).toHaveLength(1);
});

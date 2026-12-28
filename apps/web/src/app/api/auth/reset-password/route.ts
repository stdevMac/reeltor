import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { and, eq, sql } from 'drizzle-orm';
import IORedis from 'ioredis';
import {
  accounts,
  db,
  hashPassword,
  users,
  validatePasswordPolicy,
} from '@reeltor/db';
import { checkRateLimit, clientIpFromHeaders } from '@/lib/rate-limit';
import { waitForRedisReady } from '@/lib/redis-ready';
import { env } from '@/env';

export const runtime = 'nodejs';

const RESET_KEY_PREFIX = 'reeltor:pw-reset:';

const bodySchema = z.object({
  token: z.string().trim().min(16).max(256),
  password: z.string().min(1).max(1024),
});

let _redis: IORedis | null = null;
function getRedis(): IORedis {
  if (!_redis) {
    _redis = new IORedis(env.REDIS_URL, {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      connectTimeout: 1000,
      commandTimeout: 1000,
    });
    _redis.on('error', () => {});
  }
  return _redis;
}

async function consumeResetToken(tokenHash: string): Promise<string | null> {
  const redis = getRedis();
  await waitForRedisReady(redis);
  const key = `${RESET_KEY_PREFIX}${tokenHash}`;
  if (typeof redis.getdel === 'function') {
    return await redis.getdel(key);
  }
  const results = await redis.multi().get(key).del(key).exec();
  const value = results?.[0]?.[1];
  return typeof value === 'string' ? value : null;
}

export async function POST(req: Request) {
  const ip = clientIpFromHeaders(req.headers);
  const rl = await checkRateLimit(`auth:reset:${ip}`, 10, 900);
  if (!rl.allowed) {
    return NextResponse.json(
      {
        error: 'rate_limited',
        message: 'Too many requests. Please wait a few minutes and try again.',
      },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: 'invalid_json', message: 'Request body must be valid JSON.' },
      { status: 400 },
    );
  }

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: 'invalid_input',
        message: 'A valid reset token and password are required.',
      },
      { status: 400 },
    );
  }

  const { token, password } = parsed.data;
  const policy = validatePasswordPolicy(password);
  if (!policy.ok) {
    return NextResponse.json(
      { error: 'weak_password', code: policy.code, message: policy.message },
      { status: 400 },
    );
  }

  const tokenHash = createHash('sha256').update(token).digest('hex');
  let stored: string | null = null;
  try {
    stored = await consumeResetToken(tokenHash);
  } catch (err) {
    console.error('[auth/reset-password] Redis unavailable', err);
    return NextResponse.json(
      { error: 'service_unavailable', message: 'Password reset is temporarily unavailable.' },
      { status: 503 },
    );
  }

  // Stored as `userId:sessionVersion`; see forgot-password.
  const [userId, rawVersion] = (stored ?? '').split(':');
  if (!userId) {
    return NextResponse.json(
      {
        error: 'invalid_or_expired_token',
        message: 'This reset link is invalid or has expired.',
      },
      { status: 400 },
    );
  }

  const passwordHash = await hashPassword(password);
  const now = new Date();
  const updated = await db.transaction(async (tx) => {
    const target = rawVersion
      ? and(eq(users.id, userId), eq(users.sessionVersion, Number(rawVersion)))
      : eq(users.id, userId);
    const [before] = await tx
      .select({ emailVerified: users.emailVerified })
      .from(users)
      .where(target)
      .for('update');
    if (!before) return false;
    await tx
      .update(users)
      .set({
        passwordHash,
        passwordUpdatedAt: now,
        sessionVersion: sql`${users.sessionVersion} + 1`,
        // The token only ever went to this mailbox, so using it proves ownership.
        emailVerified: before.emailVerified ?? now,
        failedLoginAttempts: 0,
        lockedUntil: null,
      })
      .where(eq(users.id, userId));
    // Logins linked before that proof may belong to someone who registered this
    // address first. The owner's Google account links again by itself.
    if (!before.emailVerified) {
      await tx.delete(accounts).where(eq(accounts.userId, userId));
    }
    return true;
  });

  if (!updated) {
    return NextResponse.json(
      {
        error: 'invalid_or_expired_token',
        message: 'This reset link is invalid or has expired.',
      },
      { status: 400 },
    );
  }

  return NextResponse.json({ ok: true });
}

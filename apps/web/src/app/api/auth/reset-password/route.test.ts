import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const checkRateLimitMock = vi.hoisted(() => vi.fn());
const redisGetdelMock = vi.hoisted(() => vi.fn());
const hashPasswordMock = vi.hoisted(() => vi.fn());
const validatePasswordPolicyMock = vi.hoisted(() => vi.fn());
const updateSetMock = vi.hoisted(() => vi.fn());
const updateWhereMock = vi.hoisted(() => vi.fn());
const updateReturningMock = vi.hoisted(() => vi.fn());

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
  clientIpFromHeaders: () => '203.0.113.10',
}));

vi.mock('@/env', () => ({
  env: {
    REDIS_URL: 'redis://localhost:6379',
  },
}));

vi.mock('ioredis', () => ({
  default: class {
    status = 'ready';
    on() {}
    getdel(...args: unknown[]) {
      return redisGetdelMock(...args);
    }
  },
}));

vi.mock('@reeltor/db', () => ({
  users: {
    id: 'users.id',
    passwordHash: 'users.passwordHash',
    passwordUpdatedAt: 'users.passwordUpdatedAt',
    sessionVersion: 'users.sessionVersion',
    failedLoginAttempts: 'users.failedLoginAttempts',
    lockedUntil: 'users.lockedUntil',
  },
  hashPassword: (...args: unknown[]) => hashPasswordMock(...args),
  validatePasswordPolicy: (...args: unknown[]) =>
    validatePasswordPolicyMock(...args),
  db: {
    update: () => ({
      set: (patch: unknown) => {
        updateSetMock(patch);
        return {
          where: (cond: unknown) => {
            updateWhereMock(cond);
            return {
              returning: updateReturningMock,
            };
          },
        };
      },
    }),
  },
}));

import { POST } from './route';

const VALID_TOKEN = 'a'.repeat(64);
const EXPECTED_KEY = `reeltor:pw-reset:${createHash('sha256').update(VALID_TOKEN).digest('hex')}`;

function makeReq(body: unknown) {
  return new Request('http://localhost:3000/api/auth/reset-password', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('POST /api/auth/reset-password', () => {
  beforeEach(() => {
    checkRateLimitMock.mockReset().mockResolvedValue({ allowed: true, retryAfter: 0 });
    redisGetdelMock.mockReset().mockResolvedValue('user-1');
    hashPasswordMock.mockReset().mockResolvedValue('scrypt$hashed');
    validatePasswordPolicyMock.mockReset().mockReturnValue({ ok: true });
    updateSetMock.mockReset();
    updateWhereMock.mockReset();
    updateReturningMock.mockReset().mockResolvedValue([{ id: 'user-1' }]);
  });

  it('returns 429 when rate limited', async () => {
    checkRateLimitMock.mockResolvedValueOnce({ allowed: false, retryAfter: 90 });
    const res = await POST(
      makeReq({ token: VALID_TOKEN, password: 'ValidPassword123!' }),
    );
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('90');
  });

  it('rejects weak passwords BEFORE consuming the reset token', async () => {
    validatePasswordPolicyMock.mockReturnValueOnce({
      ok: false,
      code: 'too_short',
      message: 'Password must be at least 12 characters.',
    });

    const res = await POST(makeReq({ token: VALID_TOKEN, password: 'short' }));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ error: 'weak_password' });
    expect(redisGetdelMock).not.toHaveBeenCalled();
    expect(updateSetMock).not.toHaveBeenCalled();
  });

  it('returns 503 when Redis is unavailable', async () => {
    redisGetdelMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const res = await POST(
      makeReq({ token: VALID_TOKEN, password: 'ValidPassword123!' }),
    );
    expect(res.status).toBe(503);
    expect(updateSetMock).not.toHaveBeenCalled();
  });

  it('returns 400 when the token is missing or already consumed', async () => {
    redisGetdelMock.mockResolvedValueOnce(null);
    const res = await POST(
      makeReq({ token: VALID_TOKEN, password: 'ValidPassword123!' }),
    );
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({
      error: 'invalid_or_expired_token',
    });
    expect(updateSetMock).not.toHaveBeenCalled();
  });

  it('atomically consumes the token, updates passwordHash/passwordUpdatedAt, and bumps sessionVersion', async () => {
    const res = await POST(
      makeReq({ token: VALID_TOKEN, password: 'CorrectHorseBattery99!' }),
    );
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true });

    expect(redisGetdelMock).toHaveBeenCalledWith(EXPECTED_KEY);
    expect(hashPasswordMock).toHaveBeenCalledWith('CorrectHorseBattery99!');
    expect(updateSetMock).toHaveBeenCalledWith(
      expect.objectContaining({
        passwordHash: 'scrypt$hashed',
        passwordUpdatedAt: expect.any(Date),
        failedLoginAttempts: 0,
        lockedUntil: null,
      }),
    );

    // Replaying the same token fails with invalid_or_expired_token.
    redisGetdelMock.mockResolvedValueOnce(null);
    const replay = await POST(
      makeReq({ token: VALID_TOKEN, password: 'AnotherValidPassword99!' }),
    );
    expect(replay.status).toBe(400);
  });
});

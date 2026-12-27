import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const checkRateLimitMock = vi.hoisted(() => vi.fn());
const sendEmailMock = vi.hoisted(() => vi.fn());
const getInstanceConfigMock = vi.hoisted(() => vi.fn());
const redisSetMock = vi.hoisted(() => vi.fn());
const redisPingMock = vi.hoisted(() => vi.fn());
const selectLimitMock = vi.hoisted(() => vi.fn());

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
  clientIpFromHeaders: () => '203.0.113.10',
}));

vi.mock('@/env', () => ({
  env: {
    APP_URL: 'https://portal.example.test',
    REDIS_URL: 'redis://localhost:6379',
  },
}));

vi.mock('@/lib/instance-config', () => ({
  getInstanceConfig: (...args: unknown[]) => getInstanceConfigMock(...args),
}));

vi.mock('@reeltor/storage-notify/email', () => ({
  sendEmail: (...args: unknown[]) => sendEmailMock(...args),
}));

vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string, params?: Record<string, string>) =>
    `${key}:${params?.brand ?? ''}`,
}));

vi.mock('ioredis', () => ({
  default: class {
    status = 'ready';
    on() {}
    ping() {
      return redisPingMock();
    }
    set(...args: unknown[]) {
      return redisSetMock(...args);
    }
  },
}));

vi.mock('@reeltor/db', () => ({
  users: {
    id: 'users.id',
    email: 'users.email',
    locale: 'users.locale',
    sessionVersion: 'users.sessionVersion',
  },
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: selectLimitMock,
        }),
      }),
    }),
  },
}));

import { POST } from './route';

function makeReq(body: unknown) {
  return new Request('http://localhost:3000/api/auth/forgot-password', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('POST /api/auth/forgot-password', () => {
  beforeEach(() => {
    checkRateLimitMock.mockReset().mockResolvedValue({ allowed: true, retryAfter: 0 });
    sendEmailMock.mockReset().mockResolvedValue({ sent: true, provider: 'log' });
    getInstanceConfigMock.mockReset().mockResolvedValue({
      productName: 'Brokerage',
      appUrl: 'https://brokerage.example.test',
    });
    redisSetMock.mockReset().mockResolvedValue('OK');
    redisPingMock.mockReset().mockResolvedValue('PONG');
    selectLimitMock.mockReset().mockResolvedValue([]);
  });

  it('returns 429 when rate limited', async () => {
    checkRateLimitMock.mockResolvedValueOnce({ allowed: false, retryAfter: 120 });
    const res = await POST(makeReq({ email: 'agent@example.test' }));
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('120');
  });

  it('returns 400 on invalid email input', async () => {
    const res = await POST(makeReq({ email: 'not-an-email' }));
    expect(res.status).toBe(400);
  });

  it('returns 200 ok without storing token or sending email when account does not exist (no enumeration)', async () => {
    selectLimitMock.mockResolvedValueOnce([]);
    const res = await POST(makeReq({ email: 'unknown@example.test' }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true });
    expect(redisSetMock).not.toHaveBeenCalled();
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it('stores SHA-256 token hash in Redis with 3600s TTL and emails localized reset URL', async () => {
    selectLimitMock.mockResolvedValueOnce([
      { id: 'user-1', email: 'agent@example.test', locale: 'es-AR', sessionVersion: 3 },
    ]);

    const res = await POST(makeReq({ email: 'Agent@Example.test', locale: 'pt-BR' }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true });

    expect(redisSetMock).toHaveBeenCalledTimes(1);
    const [redisKey, storedVal, exFlag, ttl] = redisSetMock.mock.calls[0]!;
    expect(redisKey).toMatch(/^reeltor:pw-reset:[0-9a-f]{64}$/);
    // Bound to the session version so any password change voids the link.
    expect(storedVal).toBe('user-1:3');
    expect(exFlag).toBe('EX');
    expect(ttl).toBe(3600);

    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    const emailArg = sendEmailMock.mock.calls[0]![0] as {
      to: string;
      text: string;
      html: string;
    };
    expect(emailArg.to).toBe('agent@example.test');
    const urlMatch = emailArg.text.match(
      /https:\/\/brokerage\.example\.test\/pt-BR\/reset-password\?token=([0-9a-f]+)/,
    );
    expect(urlMatch).toBeTruthy();
    const rawToken = urlMatch![1]!;
    const expectedHash = createHash('sha256').update(rawToken).digest('hex');
    expect(redisKey).toBe(`reeltor:pw-reset:${expectedHash}`);
    expect(emailArg.html).toContain(urlMatch![0]);
  });

  const ACCOUNT = {
    id: 'user-1',
    email: 'agent@example.test',
    locale: 'en',
    sessionVersion: 1,
  };

  it('answers 503 for every email when Redis is down, before looking the account up', async () => {
    redisPingMock.mockRejectedValue(new Error('ECONNREFUSED'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await POST(makeReq({ email: 'agent@example.test' }));
    expect(res.status).toBe(503);
    expect(selectLimitMock).not.toHaveBeenCalled();
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it('does not wait for the mail server, which would reveal that the account exists', async () => {
    selectLimitMock.mockResolvedValueOnce([ACCOUNT]);
    sendEmailMock.mockReturnValue(new Promise(() => {}));
    const res = await POST(makeReq({ email: 'agent@example.test' }));
    expect(res.status).toBe(200);
  });
});

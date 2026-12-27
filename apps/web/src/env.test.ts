import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.AUTH_SECRET = 'test-secret-at-least-32-characters-long';
});

const MINIMAL_PROD_ENV = {
  NODE_ENV: 'production' as const,
  DATABASE_URL: 'postgres://u:p@db.prod/reeltor',
  REDIS_URL: 'redis://:prod-redis-secret@redis.prod:6379',
  AUTH_SECRET: 'real-auth-secret-at-least-32-bytes-long',
  NEXT_PHASE: undefined,
  RESEND_API_KEY: undefined,
  OPENROUTER_API_KEY: undefined,
  R2_PUBLIC_BASE_URL: undefined,
  S3_PUBLIC_BASE_URL: undefined,
  TURNSTILE_SECRET_KEY: undefined,
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: undefined,
  ADMIN_EMAILS: undefined,
  MARKETING_RETENTION_HMAC_KEY: undefined,
  MARKETING_RETENTION_HMAC_OLD_KEYS: undefined,
};

function stubAll(values: Record<string, string | undefined>): void {
  for (const [k, v] of Object.entries(values)) {
    vi.stubEnv(k, v);
  }
}

describe('OSS $0 production boot contract', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('boots in production with ONLY DATABASE_URL, REDIS_URL, and AUTH_SECRET (zero external keys)', async () => {
    vi.resetModules();
    stubAll(MINIMAL_PROD_ENV);

    const mod = await import('./env');
    expect(mod.env.DATABASE_URL).toBe(MINIMAL_PROD_ENV.DATABASE_URL);
    expect(mod.env.AUTH_SECRET).toBe(MINIMAL_PROD_ENV.AUTH_SECRET);
    expect(mod.env.RESEND_API_KEY).toBeUndefined();
    expect(mod.env.OPENROUTER_API_KEY).toBe('placeholder');
  });

  it('boots during Next.js production build phase with ZERO env vars (no DATABASE_URL or AUTH_SECRET)', async () => {
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PHASE', 'phase-production-build');
    vi.stubEnv('DATABASE_URL', undefined);
    vi.stubEnv('REDIS_URL', undefined);
    vi.stubEnv('AUTH_SECRET', undefined);

    const mod = await import('./env');
    expect(mod.env.DATABASE_URL).toMatch(/^postgresql:\/\//);
    expect(mod.env.AUTH_SECRET).toBe('placeholder');
  });

  it('rejects a malformed marketing retention old-key ring', async () => {
    vi.resetModules();
    stubAll(MINIMAL_PROD_ENV);
    vi.stubEnv(
      'MARKETING_RETENTION_HMAC_OLD_KEYS',
      'valid-old-marketing-retention-key-at-least-32-bytes,short',
    );

    await expect(import('./env')).rejects.toThrow(
      /MARKETING_RETENTION_HMAC_OLD_KEYS/,
    );
  });

  it('allows unset S3/R2 public base URL in production (local / same-origin proxy default)', async () => {
    vi.resetModules();
    stubAll({ ...MINIMAL_PROD_ENV, R2_PUBLIC_BASE_URL: undefined, S3_PUBLIC_BASE_URL: undefined });

    const mod = await import('./env');
    expect(mod.env.R2_PUBLIC_BASE_URL).toBeUndefined();
  });

  it('throws at boot when configured R2_PUBLIC_BASE_URL is not a public http(s) URL in production', async () => {
    vi.resetModules();
    stubAll({ ...MINIMAL_PROD_ENV, R2_PUBLIC_BASE_URL: 'ftp://media.reeltor.test' });

    await expect(import('./env')).rejects.toThrow(/S3_PUBLIC_BASE_URL/);
  });

  it('accepts a valid https S3_PUBLIC_BASE_URL in production', async () => {
    vi.resetModules();
    stubAll({ ...MINIMAL_PROD_ENV, S3_PUBLIC_BASE_URL: 'https://cdn.example.com' });

    const mod = await import('./env');
    expect(mod.env.S3_PUBLIC_BASE_URL).toBe('https://cdn.example.com');
  });
});

describe('assertRedisUrlTrustedForProduction (S1)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('rejects passwordless redis:// on a remote host', async () => {
    const { assertRedisUrlTrustedForProduction } = await import('./env');
    expect(() =>
      assertRedisUrlTrustedForProduction('redis://10.0.0.5:6379'),
    ).toThrow(/authentication or TLS/i);
  });

  it('accepts passworded redis:// and rediss:// on remote hosts', async () => {
    const { assertRedisUrlTrustedForProduction } = await import('./env');
    expect(() =>
      assertRedisUrlTrustedForProduction('redis://:secret@10.0.0.5:6379'),
    ).not.toThrow();
    expect(() =>
      assertRedisUrlTrustedForProduction('redis://user:secret@10.0.0.5:6379'),
    ).not.toThrow();
    expect(() =>
      assertRedisUrlTrustedForProduction('rediss://10.0.0.5:6379'),
    ).not.toThrow();
  });

  it('allows passwordless redis:// on localhost', async () => {
    const { assertRedisUrlTrustedForProduction } = await import('./env');
    expect(() =>
      assertRedisUrlTrustedForProduction('redis://localhost:6379'),
    ).not.toThrow();
    expect(() =>
      assertRedisUrlTrustedForProduction('redis://127.0.0.1:6379'),
    ).not.toThrow();
  });

  it('accepts a passwordless remote host only with the explicit opt-in', async () => {
    const { assertRedisUrlTrustedForProduction } = await import('./env');
    vi.stubEnv('REDIS_ALLOW_PASSWORDLESS', 'yes');
    expect(() =>
      assertRedisUrlTrustedForProduction('redis://red-private:6379'),
    ).toThrow(/authentication or TLS/i);
    vi.stubEnv('REDIS_ALLOW_PASSWORDLESS', 'true');
    expect(() =>
      assertRedisUrlTrustedForProduction('redis://red-private:6379'),
    ).not.toThrow();
  });

  it('throws at production boot for passwordless remote REDIS_URL', async () => {
    vi.resetModules();
    stubAll({ ...MINIMAL_PROD_ENV, REDIS_URL: 'redis://10.0.0.5:6379' });

    await expect(import('./env')).rejects.toThrow(/authentication or TLS/i);
  });

  it('boots in production with passworded redis:// or rediss://', async () => {
    for (const redisUrl of [
      'redis://:prod-redis-secret@redis.prod:6379',
      'rediss://redis.prod:6379',
    ]) {
      vi.resetModules();
      stubAll({ ...MINIMAL_PROD_ENV, REDIS_URL: redisUrl });

      const mod = await import('./env');
      expect(mod.env.REDIS_URL).toBe(redisUrl);
    }
  });
});

describe('env production EMAIL_FROM / RESEND_FROM guard when Resend is enabled', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  function prodBoot(resendFrom: string | undefined): void {
    vi.resetModules();
    stubAll(MINIMAL_PROD_ENV);
    vi.stubEnv('RESEND_API_KEY', 're_live_real');
    vi.stubEnv('EMAIL_FROM', undefined);
    vi.stubEnv('RESEND_FROM', resendFrom);
  }

  it('throws when RESEND_FROM carries no email address', async () => {
    prodBoot('Realtor');
    await expect(import('./env')).rejects.toThrow(/EMAIL_FROM/);
  });

  it('throws when RESEND_FROM has an address with no domain', async () => {
    prodBoot('Realtor <no-reply@localhost>');
    await expect(import('./env')).rejects.toThrow(/EMAIL_FROM/);
  });

  it('accepts bare, display-name, and quoted sender addresses', async () => {
    for (const from of [
      'support@example.com',
      'Realtor <support@example.com>',
      '"Realtor <support@example.com>"',
    ]) {
      prodBoot(from);
      const mod = await import('./env');
      expect(mod.env.RESEND_FROM).toContain('@');
    }
  });
});

describe('env readable boot failure for blank required vars', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('re-throws one readable error naming DATABASE_URL and pointing at .env.example', async () => {
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('NEXT_PHASE', undefined);
    vi.stubEnv('DATABASE_URL', '');

    const error = await import('./env').then(
      () => null,
      (e: unknown) => e as Error,
    );

    expect(error).toBeInstanceOf(Error);
    expect(error?.name).toBe('Error');
    expect(error?.message).toMatch(/DATABASE_URL/);
    expect(error?.message).toMatch(/\.env\.example/);
    expect(error?.message).toMatch(/empty/i);
  });

  it('names every blank/invalid var in one error', async () => {
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('NEXT_PHASE', undefined);
    vi.stubEnv('DATABASE_URL', '');
    vi.stubEnv('OPS_ASSISTANT_PER_USER_DAILY_SPEND_CAP_USD', 'not-a-number');

    const error = await import('./env').then(
      () => null,
      (e: unknown) => e as Error,
    );

    expect(error?.message).toMatch(/DATABASE_URL/);
    expect(error?.message).toMatch(/OPS_ASSISTANT_PER_USER_DAILY_SPEND_CAP_USD/);
  });

  it('treats a bare AUTH_SECRET= line as unset so dev/test still boots on the default', async () => {
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('NEXT_PHASE', undefined);
    vi.stubEnv('DATABASE_URL', 'postgres://u:p@localhost:5433/reeltor_test');
    vi.stubEnv('AUTH_SECRET', '');

    const mod = await import('./env');
    expect(mod.env.AUTH_SECRET).toBe('placeholder');
  });
});

describe('env AUTH_SECRET length & placeholder guard (M8)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('throws when AUTH_SECRET is shorter than 32 characters in production', async () => {
    vi.resetModules();
    stubAll({ ...MINIMAL_PROD_ENV, AUTH_SECRET: 'too-short' });

    await expect(import('./env')).rejects.toThrow(/AUTH_SECRET/);
  });

  it('never prints a rejected secret: /api/health serves this message publicly', async () => {
    vi.resetModules();
    stubAll({
      ...MINIMAL_PROD_ENV,
      AUTH_SECRET: 'too-short',
      MARKETING_RETENTION_HMAC_KEY: 'short-hmac',
      OPS_ASSISTANT_PER_USER_DAILY_SPEND_CAP_USD: 'not-a-number',
    });

    const error = await import('./env').then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(error?.message).toMatch(/AUTH_SECRET/);
    expect(error?.message).not.toContain('too-short');
    expect(error?.message).not.toContain('short-hmac');
    // Non-secret values are still echoed to make the fix obvious.
    expect(error?.message).toContain('not-a-number');
  });

  it('throws when AUTH_SECRET is placeholder in production runtime', async () => {
    vi.resetModules();
    stubAll({ ...MINIMAL_PROD_ENV, AUTH_SECRET: 'placeholder' });

    await expect(import('./env')).rejects.toThrow(/AUTH_SECRET/);
  });

  it('throws when AUTH_SECRET is shorter than 32 characters outside production', async () => {
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('NEXT_PHASE', undefined);
    vi.stubEnv('DATABASE_URL', 'postgres://u:p@localhost:5433/reeltor_test');
    vi.stubEnv('AUTH_SECRET', 'too-short');

    await expect(import('./env')).rejects.toThrow(/AUTH_SECRET/);
  });

  it('boots in production when AUTH_SECRET is >= 32 characters', async () => {
    vi.resetModules();
    stubAll(MINIMAL_PROD_ENV);

    const mod = await import('./env');
    expect(mod.env.AUTH_SECRET.length).toBeGreaterThanOrEqual(32);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';

describe('GET /api/health (web liveness)', () => {
  afterEach(() => {
    vi.resetModules();
    delete process.env.RELEASE_SHA;
    delete process.env.RELEASE_MANIFEST_DIGEST;
  });

  it('returns 200 without depending on Redis or worker heartbeats', async () => {
    const originalRedisUrl = process.env.REDIS_URL;
    process.env.REDIS_URL = 'redis://definitely-unreachable.invalid:6379';
    delete process.env.RELEASE_SHA;
    delete process.env.RELEASE_MANIFEST_DIGEST;

    try {
      const { GET } = await import('../src/app/api/health/route');
      const res = await GET();
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, service: 'web' });
    } finally {
      if (originalRedisUrl === undefined) {
        delete process.env.REDIS_URL;
      } else {
        process.env.REDIS_URL = originalRedisUrl;
      }
    }
  });

  it('includes non-secret release identity when RELEASE_* env is set', async () => {
    process.env.RELEASE_SHA = '0123456789abcdef0123456789abcdef01234567';
    process.env.RELEASE_MANIFEST_DIGEST = `sha256:${'d'.repeat(64)}`;

    const { GET } = await import('../src/app/api/health/route');
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      service: 'web',
      releaseSha: '0123456789abcdef0123456789abcdef01234567',
      releaseManifestDigest: `sha256:${'d'.repeat(64)}`,
    });
  });

  it('omits blank release identity fields', async () => {
    process.env.RELEASE_SHA = '   ';
    process.env.RELEASE_MANIFEST_DIGEST = '';

    const { GET } = await import('../src/app/api/health/route');
    const res = await GET();
    expect(await res.json()).toEqual({ ok: true, service: 'web' });
  });

  // Regression guard. This route used to import nothing but next/server and
  // return {ok:true} unconditionally, so a container whose production env
  // guards throw reported HEALTHY to Docker forever while every real page 500d.
  // Env validity is liveness, not readiness: a process that fails those guards
  // can never serve a request, so the healthcheck has to see it.
  it('returns 503 when the production env guards reject the configuration', async () => {
    vi.resetModules();
    vi.doMock('@/env', () => {
      throw new Error(
        'STRIPE_PORTAL_CONFIGURATION_ID must be set in production. Create a Billing Portal configuration (bpc_...).',
      );
    });

    try {
      const { GET } = await import('../src/app/api/health/route');
      const res = await GET();
      expect(res.status).toBe(503);
      const body = (await res.json()) as { ok: boolean; service: string; error: string };
      expect(body.ok).toBe(false);
      expect(body.service).toBe('web');
      // The status is what discriminates: against the pre-change route, which
      // imported nothing but next/server, this case returned 200 with ok:true.
      // The body carries the guard's message through so the failing variable is
      // named where an operator will see it; we assert only that a non-empty
      // reason survives, because vitest replaces a throwing mock factory's
      // message with its own and the exact text is not ours to control here.
      expect(typeof body.error).toBe('string');
      expect(body.error.length).toBeGreaterThan(0);
    } finally {
      vi.doUnmock('@/env');
      vi.resetModules();
    }
  });
});

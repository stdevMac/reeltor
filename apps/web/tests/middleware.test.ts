import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

type AuthedRequest = NextRequest & { auth?: unknown };

vi.mock('next-auth', () => ({
  default: () => ({
    auth:
      (handler: (req: AuthedRequest) => Response) =>
      (req: NextRequest): Response =>
        handler(req as AuthedRequest),
  }),
}));

vi.mock('next-intl/middleware', async () => {
  const { NextResponse } =
    await vi.importActual<typeof import('next/server')>('next/server');
  return {
    default: () => (req: NextRequest) =>
      NextResponse.next({ request: { headers: req.headers } }),
  };
});

const originalAuthGoogleId = process.env.AUTH_GOOGLE_ID;
const originalDevBypassAuth = process.env.DEV_BYPASS_AUTH;
const originalAuthUrl = process.env.AUTH_URL;
const originalNextAuthUrl = process.env.NEXTAUTH_URL;
const originalAppUrl = process.env.APP_URL;
const originalAuthSecret = process.env.AUTH_SECRET;
afterEach(() => {
  if (originalAuthGoogleId === undefined) {
    delete process.env.AUTH_GOOGLE_ID;
  } else {
    process.env.AUTH_GOOGLE_ID = originalAuthGoogleId;
  }
  if (originalDevBypassAuth === undefined) {
    delete process.env.DEV_BYPASS_AUTH;
  } else {
    process.env.DEV_BYPASS_AUTH = originalDevBypassAuth;
  }
  if (originalAuthUrl === undefined) delete process.env.AUTH_URL;
  else process.env.AUTH_URL = originalAuthUrl;
  if (originalNextAuthUrl === undefined) delete process.env.NEXTAUTH_URL;
  else process.env.NEXTAUTH_URL = originalNextAuthUrl;
  if (originalAppUrl === undefined) delete process.env.APP_URL;
  else process.env.APP_URL = originalAppUrl;
  if (originalAuthSecret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = originalAuthSecret;
  vi.unstubAllEnvs();
});

async function runMiddleware(
  url: string,
  init?: ConstructorParameters<typeof NextRequest>[1],
): Promise<Response> {
  vi.resetModules();
  const { default: middleware } = await import('../src/middleware');
  return middleware(new NextRequest(url, init), {});
}

describe('middleware routing', () => {
  it.each([
    '/api',
    '/api/health',
    '/api/ready',
    '/api/stripe/webhook',
    '/api/funnel/track',
    '/trpc/listings.byId',
  ])('does not locale-redirect service route %s when auth is unconfigured', async (path) => {
    process.env.AUTH_GOOGLE_ID = '';
    delete process.env.DEV_BYPASS_AUTH;

    const res = await runMiddleware(`https://reeltor.test${path}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
  });

  it('keeps configured protected API routes as JSON 401s instead of HTML redirects', async () => {
    process.env.AUTH_GOOGLE_ID = 'google-client-id';
    delete process.env.DEV_BYPASS_AUTH;

    const res = await runMiddleware('https://reeltor.test/api/videos');
    expect(res.status).toBe(401);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('location')).toBeNull();
    await expect(res.json()).resolves.toEqual({ error: 'unauthorized' });
  });

  it('recovers bare app URLs to the locale-prefixed app route', async () => {
    process.env.AUTH_GOOGLE_ID = '';
    delete process.env.DEV_BYPASS_AUTH;

    const req = new NextRequest(
      'https://reeltor.test/app/listings?sort=active',
      { headers: { cookie: 'NEXT_LOCALE=pt-BR' } },
    );
    vi.resetModules();
    const { default: middleware } = await import('../src/middleware');

    const res = await middleware(req, {});
    expect(res.status).toBeGreaterThanOrEqual(300);
    expect(res.status).toBeLessThan(400);
    expect(res.headers.get('location')).toBe(
      'https://reeltor.test/pt-BR/app/listings?sort=active',
    );
  });
});

describe('middleware host + origin gates (SEC-01 / SEC-08)', () => {
  it('SEC-01: rejects unexpected Host when AUTH_URL is pinned (prod)', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    process.env.AUTH_URL = 'https://example.com';
    process.env.AUTH_SECRET = 'test-auth-secret-not-placeholder';
    process.env.AUTH_GOOGLE_ID = 'google-client-id';
    delete process.env.DEV_BYPASS_AUTH;

    const res = await runMiddleware('https://evil.example/en/app', {
      headers: { host: 'evil.example' },
    });
    expect(res.status).toBe(400);
    expect(await res.text()).toBe('Invalid host');
  });

  it('SEC-01: allows internal container health/readiness probes when AUTH_URL is pinned (prod)', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    process.env.AUTH_URL = 'https://example.com';
    process.env.AUTH_SECRET = 'test-auth-secret-not-placeholder';
    delete process.env.DEV_BYPASS_AUTH;

    const healthRes = await runMiddleware('http://127.0.0.1:3000/api/health', {
      headers: { host: '127.0.0.1:3000' },
    });
    expect(healthRes.status).toBe(200);

    const readyRes = await runMiddleware('http://web:3000/api/ready', {
      headers: { host: 'web:3000' },
    });
    expect(readyRes.status).toBe(200);
  });

  it('SEC-08: rejects cookie mutations from a foreign Origin', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    process.env.AUTH_URL = 'https://example.com';
    process.env.APP_URL = 'https://example.com';
    process.env.AUTH_SECRET = 'test-auth-secret-not-placeholder';
    process.env.AUTH_GOOGLE_ID = 'google-client-id';
    delete process.env.DEV_BYPASS_AUTH;

    const res = await runMiddleware('https://example.com/api/videos', {
      method: 'POST',
      headers: {
        host: 'example.com',
        origin: 'https://evil.example',
        'content-type': 'application/json',
      },
    });
    expect(res.status).toBe(403);
    expect(await res.text()).toBe('Invalid origin');
  });

  it('SEC-08: allows Stripe webhook POSTs without browser Origin', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    process.env.AUTH_URL = 'https://example.com';
    process.env.AUTH_SECRET = 'test-auth-secret-not-placeholder';
    process.env.AUTH_GOOGLE_ID = 'google-client-id';
    delete process.env.DEV_BYPASS_AUTH;

    const res = await runMiddleware(
      'https://example.com/api/stripe/webhook',
      {
        method: 'POST',
        headers: {
          host: 'example.com',
          // no origin/referer — webhooks are signature-authenticated
        },
      },
    );
    // Not blocked by origin gate (would be 403). Handler may 400 on body.
    expect(res.status).not.toBe(403);
    expect(res.status).not.toBe(400); // host gate
  });

  it('S4: throws when DEV_BYPASS_AUTH is set with a production APP_URL even if NODE_ENV is not production', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    process.env.DEV_BYPASS_AUTH = '1';
    process.env.APP_URL = 'https://example.com';
    process.env.AUTH_URL = 'https://example.com';
    process.env.AUTH_SECRET = 'test-auth-secret-not-placeholder';
    process.env.AUTH_GOOGLE_ID = 'google-client-id';

    await expect(
      runMiddleware('https://example.com/en/app'),
    ).rejects.toThrow(/DEV_BYPASS_AUTH=1 must NEVER/);
  });

  it('P1 #1: rejects spoofed X-Forwarded-Host when AUTH_URL is pinned (prod)', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    process.env.AUTH_URL = 'https://example.com';
    process.env.AUTH_SECRET = 'test-auth-secret-not-placeholder';
    delete process.env.DEV_BYPASS_AUTH;

    const res = await runMiddleware('https://example.com/en/sign-in', {
      headers: {
        host: 'example.com',
        'x-forwarded-host': 'phish.evil.example',
      },
    });
    expect(res.status).toBe(400);
    expect(await res.text()).toBe('Invalid host');
  });

  it('P0 #6: allows internal Host: web:3000 ONLY for POST /api/whatsapp/evolution/webhook', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    process.env.AUTH_URL = 'https://example.com';
    process.env.AUTH_SECRET = 'test-auth-secret-not-placeholder';
    delete process.env.DEV_BYPASS_AUTH;

    const evoRes = await runMiddleware(
      'http://web:3000/api/whatsapp/evolution/webhook',
      {
        method: 'POST',
        headers: { host: 'web:3000' },
      },
    );
    expect(evoRes.status).toBe(200);

    const appRes = await runMiddleware('http://web:3000/en/app', {
      headers: { host: 'web:3000' },
    });
    expect(appRes.status).toBe(400);
  });

  it('P2: rejects Sec-Fetch-Site: cross-site on cookie-auth mutations even without Origin/Referer and anchors webhook exemptions', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    process.env.AUTH_URL = 'https://example.com';
    process.env.APP_URL = 'https://example.com';
    process.env.AUTH_SECRET = 'test-auth-secret-not-placeholder';
    delete process.env.DEV_BYPASS_AUTH;

    const csrfRes = await runMiddleware('https://example.com/api/videos', {
      method: 'POST',
      headers: {
        host: 'example.com',
        'sec-fetch-site': 'cross-site',
      },
    });
    expect(csrfRes.status).toBe(403);

    // Unanchored substring in path must NOT bypass Origin check
    const bypassRes = await runMiddleware(
      'https://example.com/api/admin/settings/api/telegram/webhook',
      {
        method: 'POST',
        headers: {
          host: 'example.com',
          origin: 'https://evil.example',
        },
      },
    );
    expect(bypassRes.status).toBe(403);
  });
});

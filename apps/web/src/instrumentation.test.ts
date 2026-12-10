import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const startRefreshLoop = vi.hoisted(() => vi.fn());
const stripeClient = vi.hoisted(() => ({ prices: { retrieve: vi.fn() } }));

vi.mock('@/lib/stripe-price-readiness', () => ({
  startSeatPriceReadinessRefreshLoop: startRefreshLoop,
}));
vi.mock('@/lib/stripe', () => ({ stripe: stripeClient }));

describe('server instrumentation seat-price readiness wiring', () => {
  const originalRuntime = process.env.NEXT_RUNTIME;
  const originalStripeKey = process.env.STRIPE_SECRET_KEY;
  const originalSentryDsn = process.env.SENTRY_DSN_WEB;

  beforeEach(() => {
    vi.resetModules();
    startRefreshLoop.mockClear();
    process.env.SENTRY_DSN_WEB = '';
  });

  afterEach(() => {
    if (originalRuntime === undefined) delete process.env.NEXT_RUNTIME;
    else process.env.NEXT_RUNTIME = originalRuntime;
    if (originalStripeKey === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = originalStripeKey;
    if (originalSentryDsn === undefined) delete process.env.SENTRY_DSN_WEB;
    else process.env.SENTRY_DSN_WEB = originalSentryDsn;
  });

  it('starts the provider warm/refresh lifecycle on a Node production boot', async () => {
    process.env.NEXT_RUNTIME = 'nodejs';
    process.env.STRIPE_SECRET_KEY = 'sk_live_real_test_fixture';
    const { register } = await import('./instrumentation');

    await register();

    expect(startRefreshLoop).toHaveBeenCalledTimes(1);
    expect(startRefreshLoop).toHaveBeenCalledWith(stripeClient);
  });

  it.each([
    ['placeholder key', 'nodejs', 'sk_test_placeholder'],
    ['Edge runtime', 'edge', 'sk_live_real_test_fixture'],
  ])('does not start the lifecycle for %s', async (_label, runtime, key) => {
    process.env.NEXT_RUNTIME = runtime;
    process.env.STRIPE_SECRET_KEY = key;
    const { register } = await import('./instrumentation');

    await register();

    expect(startRefreshLoop).not.toHaveBeenCalled();
  });
});

describe('server instrumentation boots the env guards', () => {
  const originalRuntime = process.env.NEXT_RUNTIME;

  beforeEach(() => {
    vi.resetModules();
    process.env.SENTRY_DSN_WEB = '';
  });

  afterEach(() => {
    if (originalRuntime === undefined) delete process.env.NEXT_RUNTIME;
    else process.env.NEXT_RUNTIME = originalRuntime;
    vi.doUnmock('@/env');
    vi.resetModules();
  });

  // register() used to read raw process.env and never import @/env, so none of
  // the "fail closed at boot" guards actually ran at boot. In Next standalone
  // they fired on first request to an affected route instead, behind a
  // healthcheck that returned 200 unconditionally, which is how a fatally
  // misconfigured container could report healthy forever.
  it('surfaces an env guard failure at boot on the Node runtime', async () => {
    process.env.NEXT_RUNTIME = 'nodejs';
    vi.doMock('@/env', () => {
      throw new Error('STRIPE_PORTAL_CONFIGURATION_ID must be set in production.');
    });

    const { register } = await import('./instrumentation');

    await expect(register()).rejects.toThrow();
  });

  it('does not import the Node env module on the Edge runtime', async () => {
    process.env.NEXT_RUNTIME = 'edge';
    vi.doMock('@/env', () => {
      throw new Error('edge should never evaluate this');
    });

    const { register } = await import('./instrumentation');

    await expect(register()).resolves.toBeUndefined();
  });
});

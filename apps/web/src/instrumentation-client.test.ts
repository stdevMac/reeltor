// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const initMock = vi.fn();
const captureRouterTransitionStart = vi.fn();

vi.mock('@sentry/nextjs', () => ({
  init: (...args: unknown[]) => initMock(...args),
  captureRouterTransitionStart: (...args: unknown[]) =>
    captureRouterTransitionStart(...args),
}));

beforeEach(() => {
  localStorage.clear();
  initMock.mockClear();
  captureRouterTransitionStart.mockClear();
  vi.resetModules();
  vi.unstubAllEnvs();
});

afterEach(() => {
  localStorage.clear();
  vi.unstubAllEnvs();
});

describe('instrumentation-client Sentry consent gate', () => {
  it('does not init Sentry when consent is unset even with a DSN', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', 'https://example@sentry.test/1');
    const mod = await import('./instrumentation-client');
    expect(initMock).not.toHaveBeenCalled();
    mod.onRouterTransitionStart('/x', 'push');
    expect(captureRouterTransitionStart).not.toHaveBeenCalled();
  });

  it('inits Sentry once when consent is all and DSN is set', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', 'https://example@sentry.test/1');
    localStorage.setItem('cookie_consent', 'all');
    const mod = await import('./instrumentation-client');
    expect(initMock).toHaveBeenCalledTimes(1);
    mod.onRouterTransitionStart('/x', 'push');
    expect(captureRouterTransitionStart).toHaveBeenCalledTimes(1);
  });

  it('inits Sentry after consent flips to all without reload', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', 'https://example@sentry.test/1');
    const mod = await import('./instrumentation-client');
    expect(initMock).not.toHaveBeenCalled();

    const { writeConsent } = await import('./lib/consent');
    writeConsent('all');
    expect(initMock).toHaveBeenCalledTimes(1);
    expect(mod.__isBrowserSentryInitialized()).toBe(true);
  });
});

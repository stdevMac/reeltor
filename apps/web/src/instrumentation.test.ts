import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const bootstrapFirstAdmin = vi.hoisted(() => vi.fn());
const ensureSettingsPubSubWired = vi.hoisted(() => vi.fn());

vi.mock('@reeltor/db', () => ({ bootstrapFirstAdmin }));
vi.mock('@/lib/instance-config', () => ({ ensureSettingsPubSubWired }));

describe('server instrumentation first-admin bootstrap', () => {
  const originalRuntime = process.env.NEXT_RUNTIME;
  const originalPhase = process.env.NEXT_PHASE;

  beforeEach(() => {
    vi.resetModules();
    vi.doMock('@/env', () => ({ env: {} }));
    bootstrapFirstAdmin.mockReset().mockResolvedValue({ status: 'skipped' });
    ensureSettingsPubSubWired.mockReset();
    process.env.SENTRY_DSN_WEB = '';
    delete process.env.NEXT_PHASE;
  });

  afterEach(() => {
    if (originalRuntime === undefined) delete process.env.NEXT_RUNTIME;
    else process.env.NEXT_RUNTIME = originalRuntime;
    if (originalPhase === undefined) delete process.env.NEXT_PHASE;
    else process.env.NEXT_PHASE = originalPhase;
    vi.doUnmock('@/env');
  });

  it('bootstraps the first admin and wires settings invalidation on a Node boot', async () => {
    process.env.NEXT_RUNTIME = 'nodejs';
    const { register } = await import('./instrumentation');

    await register();

    expect(bootstrapFirstAdmin).toHaveBeenCalledTimes(1);
    expect(ensureSettingsPubSubWired).toHaveBeenCalledTimes(1);
  });

  it('keeps booting when the database is not reachable yet', async () => {
    process.env.NEXT_RUNTIME = 'nodejs';
    bootstrapFirstAdmin.mockRejectedValue(new Error('ECONNREFUSED'));
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { register } = await import('./instrumentation');

    await expect(register()).resolves.toBeUndefined();
    expect(ensureSettingsPubSubWired).toHaveBeenCalledTimes(1);
    errorLog.mockRestore();
  });

  it.each([
    ['the Edge runtime', 'edge', undefined],
    ['next build', 'nodejs', 'phase-production-build'],
  ])('does not touch the database during %s', async (_label, runtime, phase) => {
    process.env.NEXT_RUNTIME = runtime;
    if (phase) process.env.NEXT_PHASE = phase;
    const { register } = await import('./instrumentation');

    await register();

    expect(bootstrapFirstAdmin).not.toHaveBeenCalled();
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
      throw new Error('AUTH_SECRET must be set in production.');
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

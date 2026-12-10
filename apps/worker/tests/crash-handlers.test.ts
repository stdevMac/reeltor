import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';

/**
 * A worker that survives an uncaught exception is worse than one that dies:
 * it keeps its BullMQ locks, keeps claiming jobs, and keeps writing the
 * heartbeat the Docker healthcheck reads, so the container stays GREEN while
 * every job silently dies. Registering ANY 'uncaughtException' listener
 * disables Node's default print-and-exit, so the listener itself must exit.
 *
 * The handlers also have to be registered unconditionally. When they were
 * nested inside `if (SENTRY_DSN_WORKER)` the process had two opposite crash
 * behaviours selected by an unrelated monitoring env var: zombie in prod
 * (DSN set, listener present, never exits), hard exit in dev (no listener,
 * Node default applies).
 */

const sentry = vi.hoisted(() => ({
  init: vi.fn(),
  captureException: vi.fn(),
  flush: vi.fn(async (_timeout?: number) => true),
}));

vi.mock('@sentry/node', () => sentry);

type CrashEvent = 'uncaughtException' | 'unhandledRejection';
type CrashHandler = (arg: unknown) => void;

const EVENTS: CrashEvent[] = ['uncaughtException', 'unhandledRejection'];
const emitter = process as unknown as NodeJS.EventEmitter;

let addedListeners: Array<{ event: CrashEvent; fn: CrashHandler }> = [];
let exitSpy: MockInstance;
let errorSpy: MockInstance;
const originalDsn = process.env.SENTRY_DSN_WORKER;

/** The single handler this module is expected to have registered. */
function only(list: CrashHandler[]): CrashHandler {
  expect(list).toHaveLength(1);
  const fn = list[0];
  if (!fn) throw new Error('no crash handler registered');
  return fn;
}

/**
 * Imports the instrumentation module fresh and returns whichever process
 * listeners it added, so the assertions never depend on listeners vitest or
 * other test files installed.
 */
async function loadInstrumentation(dsn: string | undefined): Promise<{
  handlers: Record<CrashEvent, CrashHandler[]>;
}> {
  const before: Record<CrashEvent, Set<unknown>> = {
    uncaughtException: new Set(process.listeners('uncaughtException')),
    unhandledRejection: new Set(process.listeners('unhandledRejection')),
  };

  if (dsn === undefined) delete process.env.SENTRY_DSN_WORKER;
  else process.env.SENTRY_DSN_WORKER = dsn;

  vi.resetModules();
  await import('../src/instrumentation.js');

  const handlers: Record<CrashEvent, CrashHandler[]> = {
    uncaughtException: [],
    unhandledRejection: [],
  };

  for (const event of EVENTS) {
    for (const listener of emitter.listeners(event)) {
      if (before[event].has(listener)) continue;
      const fn = listener as unknown as CrashHandler;
      addedListeners.push({ event, fn });
      handlers[event].push(fn);
    }
  }
  return { handlers };
}

beforeEach(() => {
  addedListeners = [];
  sentry.init.mockClear();
  sentry.captureException.mockClear();
  sentry.flush.mockClear();
  sentry.flush.mockImplementation(async () => true);
  exitSpy = vi
    .spyOn(process, 'exit')
    .mockImplementation((() => undefined) as never);
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  for (const { event, fn } of addedListeners) emitter.removeListener(event, fn);
  addedListeners = [];
  exitSpy.mockRestore();
  errorSpy.mockRestore();
  if (originalDsn === undefined) delete process.env.SENTRY_DSN_WORKER;
  else process.env.SENTRY_DSN_WORKER = originalDsn;
  vi.resetModules();
});

describe('worker crash handlers', () => {
  it('registers both handlers when SENTRY_DSN_WORKER is unset', async () => {
    const { handlers } = await loadInstrumentation(undefined);
    expect(handlers.uncaughtException).toHaveLength(1);
    expect(handlers.unhandledRejection).toHaveLength(1);
    expect(sentry.init).not.toHaveBeenCalled();
  });

  it('registers both handlers when SENTRY_DSN_WORKER is set', async () => {
    const { handlers } = await loadInstrumentation(
      'https://public@sentry.example/42',
    );
    expect(handlers.uncaughtException).toHaveLength(1);
    expect(handlers.unhandledRejection).toHaveLength(1);
    expect(sentry.init).toHaveBeenCalledTimes(1);
  });

  it('exits non-zero on uncaughtException with no DSN configured', async () => {
    const { handlers } = await loadInstrumentation(undefined);
    only(handlers.uncaughtException)(new Error('boom'));
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(sentry.captureException).not.toHaveBeenCalled();
  });

  it('exits non-zero on unhandledRejection with no DSN configured', async () => {
    const { handlers } = await loadInstrumentation(undefined);
    only(handlers.unhandledRejection)(new Error('nope'));
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('captures, flushes and still exits on uncaughtException with a DSN', async () => {
    const { handlers } = await loadInstrumentation(
      'https://public@sentry.example/42',
    );
    only(handlers.uncaughtException)(new Error('boom'));
    expect(sentry.captureException).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(1));
    expect(sentry.flush).toHaveBeenCalledTimes(1);
    // The flush window must be bounded: an unreachable Sentry ingest cannot be
    // allowed to keep a broken worker holding its BullMQ locks.
    const timeout = sentry.flush.mock.calls[0]?.[0];
    expect(typeof timeout).toBe('number');
    expect(timeout).toBeLessThanOrEqual(5_000);
  });

  it('captures and exits on unhandledRejection with a DSN', async () => {
    const { handlers } = await loadInstrumentation(
      'https://public@sentry.example/42',
    );
    only(handlers.unhandledRejection)('string reason');
    expect(sentry.captureException).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(1));
  });

  it('exits even when the Sentry flush rejects', async () => {
    sentry.flush.mockImplementation(async () => {
      throw new Error('sentry unreachable');
    });
    const { handlers } = await loadInstrumentation(
      'https://public@sentry.example/42',
    );
    only(handlers.uncaughtException)(new Error('boom'));
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(1));
  });
});

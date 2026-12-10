/**
 * Worker-side Sentry init + process-level crash handling. Imported FIRST from
 * src/index.ts so Sentry patches happen before any other module loads.
 *
 * Sentry reporting no-ops when SENTRY_DSN_WORKER is unset (dev, CI, anyone
 * running the worker locally without monitoring). The crash handlers are
 * registered UNCONDITIONALLY: they are process-lifecycle behaviour, not
 * monitoring. Nesting them inside the DSN check gave the worker two opposite
 * crash behaviours chosen by an unrelated env var, and the production one was
 * the dangerous half. Registering any 'uncaughtException' listener disables
 * Node's default print-and-exit, so with a DSN set an uncaught exception left
 * a ZOMBIE worker: still holding its BullMQ locks, still claiming jobs, still
 * writing the heartbeat the Docker healthcheck reads, so the container stayed
 * green while every job silently died.
 *
 * Async BullMQ job failures are reported separately via reportJobFailure()
 * from each queue's `failed` handler; those are not process crashes.
 *
 * Uses its OWN project DSN (SENTRY_DSN_WORKER): web, worker and wa-runner are
 * three isolated Sentry projects that share one .env, so the DSN var names
 * must differ.
 */
import * as Sentry from '@sentry/node';

const dsn = process.env.SENTRY_DSN_WORKER;
const sentryEnabled = Boolean(dsn);

if (dsn) {
  Sentry.init({
    dsn,
    tracesSampleRate: 0.1,
    enabled: true,
    environment: process.env.NODE_ENV,
    release: process.env.SENTRY_RELEASE,
  });
}

/**
 * How long we let Sentry ship the crash report before killing the process.
 * Bounded on purpose: an unreachable Sentry ingest must never be the reason a
 * broken worker keeps running.
 */
const FLUSH_TIMEOUT_MS = 2_000;
/** Backstop in case flush() itself never settles despite its own timeout. */
const FORCE_EXIT_MS = FLUSH_TIMEOUT_MS + 500;

function crash(
  kind: 'uncaughtException' | 'unhandledRejection',
  cause: unknown,
) {
  console.error(`[worker] ${kind}`, cause);

  // Exit code 1, never 0: docker-compose.prod.yml runs the worker with
  // `restart: unless-stopped`, so a non-zero exit is what gets a healthy
  // process back. Exiting is also what Node would have done on its own.
  if (!sentryEnabled) {
    process.exit(1);
    return;
  }

  Sentry.captureException(
    cause instanceof Error ? cause : new Error(String(cause)),
  );
  const forceExit = setTimeout(() => process.exit(1), FORCE_EXIT_MS);
  void Promise.resolve(Sentry.flush(FLUSH_TIMEOUT_MS))
    .catch(() => undefined)
    .then(() => {
      clearTimeout(forceExit);
      process.exit(1);
    });
}

process.on('uncaughtException', (err) => crash('uncaughtException', err));

// Same exit path as uncaughtException, deliberately. Node's own default since
// v15 is --unhandled-rejections=throw, i.e. an unhandled rejection becomes an
// uncaught exception and kills the process. Swallowing it here would leave the
// worker running on unknown state, which is the failure mode this module
// exists to prevent.
process.on('unhandledRejection', (reason) =>
  crash('unhandledRejection', reason),
);

export { Sentry };

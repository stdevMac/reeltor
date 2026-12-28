import type { Instrumentation } from 'next';

/**
 * Web server-side Sentry init (Node + Edge runtimes), boot-time env validation,
 * and idempotent first-admin bootstrap (when ADMIN_EMAIL + ADMIN_PASSWORD are set).
 */
export async function register() {
  const dsn = process.env.SENTRY_DSN_WEB;
  if (dsn) {
    if (
      process.env.NEXT_RUNTIME === 'nodejs' ||
      process.env.NEXT_RUNTIME === 'edge'
    ) {
      const Sentry = await import('@sentry/nextjs');
      Sentry.init({
        dsn,
        tracesSampleRate: 0.1,
        environment: process.env.NODE_ENV,
        release: process.env.SENTRY_RELEASE,
      });
    }
  }

  if (process.env.NEXT_RUNTIME === 'nodejs') {
    await import('@/env');
    if (process.env.NEXT_PHASE !== 'phase-production-build') {
      try {
        const { bootstrapFirstAdmin } = await import('@reeltor/db');
        const result = await bootstrapFirstAdmin();
        if (result.status === 'created') {
          // eslint-disable-next-line no-console
          console.info(`[boot] created initial admin user ${result.email}`);
        }
      } catch (err) {
        // Never crash server boot on transient DB readiness races; log clearly.
        // eslint-disable-next-line no-console
        console.error('[boot] bootstrapFirstAdmin failed:', err);
      }
      try {
        const { ensureSettingsPubSubWired } = await import('@/lib/instance-config');
        ensureSettingsPubSubWired();
        const { applyLiveAppUrl } = await import('@reeltor/db');
        await applyLiveAppUrl();
      } catch {
        // Non-fatal.
      }
    }
  }
}

export const onRequestError: Instrumentation.onRequestError = async (
  ...args
) => {
  if (!process.env.SENTRY_DSN_WEB) return;
  const Sentry = await import('@sentry/nextjs');
  Sentry.captureRequestError(...args);
};

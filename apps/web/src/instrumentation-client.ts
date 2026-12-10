/**
 * Next.js 15 client-side Sentry init. Loaded by the framework when this
 * file exists at `src/instrumentation-client.ts`.
 *
 * Browser Sentry is OPTIONAL tracking: it initializes only after the visitor
 * accepts `cookie_consent=all`. Until then (and for `essential` / `unset`),
 * `onRouterTransitionStart` is a no-op so App Router transitions never phone
 * home without consent.
 *
 * No-ops when NEXT_PUBLIC_SENTRY_DSN is unset, so dev/CI never see a Sentry
 * network call. This is the browser side of the `reeltor-web` Sentry project:
 * same DSN as the server-side SENTRY_DSN_WEB.
 *
 * BUILD TIME, not runtime. This file ships to the browser, so Next inlines both
 * reads below as string constants while bundling. The container's runtime .env
 * cannot change them. Both are therefore passed into the image as build args
 * (`ARG`/`ENV` in apps/web/Dockerfile, wired from `web.build.args` in
 * docker-compose.prod.yml), and changing either needs a rebuild. Enforced by
 * apps/web/tests/client-env-build-args.test.ts.
 */
import * as Sentry from '@sentry/nextjs';
import {
  allowsOptionalTracking,
  subscribeConsent,
} from '@/lib/consent';

let sentryInitialized = false;

function initBrowserSentry(): void {
  if (sentryInitialized) return;
  if (!allowsOptionalTracking()) return;

  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN ?? '';
  if (!dsn) return;

  Sentry.init({
    dsn,
    tracesSampleRate: 0.1,
    enabled: true,
    environment: process.env.NODE_ENV,
    // `|| undefined`: the build arg defaults to "" when the operator leaves the
    // release unset, and an empty-string release is worse than none — Sentry
    // would group every event under a blank release instead of falling back to
    // "no release set".
    release: process.env.NEXT_PUBLIC_SENTRY_RELEASE || undefined,
  });
  sentryInitialized = true;
}

// Attempt immediately when consent was already granted on a prior visit.
initBrowserSentry();

// React to Accept-all / withdraw without requiring a full page load.
if (typeof window !== 'undefined') {
  subscribeConsent(() => {
    initBrowserSentry();
  });
}

/**
 * Required by the Sentry SDK to instrument App Router client navigations.
 * Returns a no-op until (and unless) browser Sentry has been initialized
 * under `all` consent.
 */
export function onRouterTransitionStart(
  ...args: Parameters<typeof Sentry.captureRouterTransitionStart>
): void {
  if (!sentryInitialized) return;
  Sentry.captureRouterTransitionStart(...args);
}

/** Test-only introspection. */
export function __isBrowserSentryInitialized(): boolean {
  return sentryInitialized;
}

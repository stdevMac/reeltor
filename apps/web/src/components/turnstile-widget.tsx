'use client';

import { useEffect, useRef } from 'react';

/** Default wait before treating a silent Turnstile as failed (ms). */
export const TURNSTILE_DEFAULT_TIMEOUT_MS = 12_000;

interface TurnstileFieldProps {
  /**
   * The Turnstile public site key, passed from a Server Component so it comes
   * from the RUNTIME env. Reading `process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY`
   * directly in this client module would bind the BUILD-time value (a
   * placeholder in the Docker image), which is the bug that left the widget
   * silently unrendered in production.
   */
  siteKey: string;
  /**
   * Fires with the challenge token once solved, and with null when the token
   * expires or the challenge errors. Lets a parent gate its submit button on
   * an actual token instead of trusting the hidden input to be filled in time.
   */
  onToken?: (token: string | null) => void;
  /**
   * Fires once when the widget fails to load/render, the challenge errors, or
   * no token arrives within `timeoutMs`. Parents should leave Send disabled
   * (security: do not skip verification) and offer a retry that bumps
   * `resetNonce`.
   */
  onError?: () => void;
  /**
   * Fires when a previously issued token expires before submit. Parent should
   * clear its stored token (onToken(null) also fires) so Send re-gates.
   */
  onExpire?: () => void;
  /**
   * Turnstile UI language (e.g. 'en', 'es', 'pt-br'). Defaults to 'auto' (the
   * browser's Accept-Language), which is why the challenge could render in a
   * different language than the page. Pass the page locale so the widget
   * matches what the buyer is reading.
   */
  language?: string;
  /**
   * Bump this to force a fresh challenge. Turnstile tokens are single-use
   * server-side, so a parent that re-submits after a server rejection which
   * already redeemed the token (e.g. a booking slot-taken 409 retry) must reset
   * the widget first. Each new value resets the widget and clears the parent
   * token via onToken(null); the callback fires again with the new token once
   * the challenge re-solves. Also re-attempts render when the widget never
   * mounted (script blocked / domain mismatch). Omit when no retry path
   * consumes the token.
   */
  resetNonce?: number;
  /**
   * How long to wait for a token before calling onError once. Defaults to
   * TURNSTILE_DEFAULT_TIMEOUT_MS (12s). Pass 0 to disable the timeout.
   */
  timeoutMs?: number;
}

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string;
          theme: string;
          language?: string;
          callback?: (token: string) => void;
          'expired-callback'?: () => void;
          'error-callback'?: () => void;
        },
      ) => string;
      reset: (widgetId: string) => void;
      remove?: (widgetId: string) => void;
    };
  }
}

/**
 * Renders a Cloudflare Turnstile widget INSIDE the surrounding <form>. On a
 * successful challenge Turnstile injects a hidden `cf-turnstile-response` input
 * into this container, which the form then submits and the server verifies via
 * verifyTurnstile(). Place this as a child of the <form> that posts to a
 * contact action; nothing else is required.
 */
export function TurnstileField({
  siteKey,
  onToken,
  onError,
  onExpire,
  language,
  resetNonce,
  timeoutMs = TURNSTILE_DEFAULT_TIMEOUT_MS,
}: TurnstileFieldProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);
  // Keep the latest callbacks without re-rendering the (stateful, iframe-backed)
  // widget when the parent re-creates the closure each render.
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;
  // Guard so timeout / multi-error paths only surface one onError to the parent.
  const errorReportedRef = useRef(false);
  const tokenReceivedRef = useRef(false);
  // Skip the initial resetNonce effect (parent often starts at 0); only act on
  // subsequent bumps from retry / post-submit refresh.
  const skipInitialResetRef = useRef(true);
  const timeoutIdRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollIdRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const clearTimers = () => {
    if (timeoutIdRef.current !== null) {
      clearTimeout(timeoutIdRef.current);
      timeoutIdRef.current = null;
    }
    if (pollIdRef.current !== null) {
      clearInterval(pollIdRef.current);
      pollIdRef.current = null;
    }
  };

  const reportError = () => {
    if (errorReportedRef.current || tokenReceivedRef.current) return;
    errorReportedRef.current = true;
    onTokenRef.current?.(null);
    onErrorRef.current?.();
  };

  const armTimeout = () => {
    if (timeoutIdRef.current !== null) {
      clearTimeout(timeoutIdRef.current);
      timeoutIdRef.current = null;
    }
    if (timeoutMs <= 0) return;
    timeoutIdRef.current = setTimeout(() => {
      if (!tokenReceivedRef.current) reportError();
    }, timeoutMs);
  };

  const tryRender = () => {
    if (!window.turnstile || !containerRef.current || widgetIdRef.current) return false;
    try {
      widgetIdRef.current = window.turnstile.render(containerRef.current, {
        sitekey: siteKey,
        theme: 'auto',
        ...(language ? { language } : {}),
        callback: (token: string) => {
          tokenReceivedRef.current = true;
          errorReportedRef.current = false;
          if (timeoutIdRef.current !== null) {
            clearTimeout(timeoutIdRef.current);
            timeoutIdRef.current = null;
          }
          onTokenRef.current?.(token);
        },
        'expired-callback': () => {
          tokenReceivedRef.current = false;
          onTokenRef.current?.(null);
          onExpireRef.current?.();
          // Expired token: re-arm so a stuck re-challenge still recovers.
          armTimeout();
        },
        'error-callback': () => {
          reportError();
        },
      });
      return true;
    } catch {
      reportError();
      return false;
    }
  };

  const ensureScriptAndRender = () => {
    const scriptId = 'cf-turnstile-script';
    let script = document.getElementById(scriptId) as HTMLScriptElement | null;
    if (!script) {
      script = document.createElement('script');
      script.id = scriptId;
      // render=explicit: without it api.js auto-scans for `.cf-turnstile`
      // elements and implicit-renders them from data-sitekey (which we don't
      // set) — that scan throws TurnstileError and no widget ever renders.
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.defer = true;
      // Only surface a load failure if the global never appears — a cached
      // turnstile from a prior mount (or a test double) still works.
      script.onerror = () => {
        if (!window.turnstile) reportError();
      };
      document.head.appendChild(script);
    }

    if (tryRender()) return;

    if (pollIdRef.current !== null) clearInterval(pollIdRef.current);
    pollIdRef.current = setInterval(() => {
      if (tryRender() && pollIdRef.current !== null) {
        clearInterval(pollIdRef.current);
        pollIdRef.current = null;
      }
    }, 100);
  };

  useEffect(() => {
    if (!siteKey || !containerRef.current) return;
    errorReportedRef.current = false;
    tokenReceivedRef.current = false;
    ensureScriptAndRender();
    armTimeout();

    return () => {
      clearTimers();
    };
    // Intentionally re-run only when site/lang/timeout change; buyer retry uses
    // resetNonce below so we keep the iframe and call turnstile.reset().
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteKey, language, timeoutMs]);

  // Reset on demand (single-use token consumed, or buyer retry after failure).
  // Skip the initial mount value; only act when the parent bumps the nonce.
  useEffect(() => {
    if (resetNonce === undefined) return;
    if (skipInitialResetRef.current) {
      skipInitialResetRef.current = false;
      return;
    }

    errorReportedRef.current = false;
    tokenReceivedRef.current = false;
    onTokenRef.current?.(null);
    armTimeout();

    if (widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
        return;
      } catch {
        try {
          window.turnstile.remove?.(widgetIdRef.current);
        } catch {
          // ignore
        }
        widgetIdRef.current = null;
        if (containerRef.current) containerRef.current.innerHTML = '';
      }
    }

    // No live widget (or reset threw): re-attempt full render/script load.
    widgetIdRef.current = null;
    if (containerRef.current) containerRef.current.innerHTML = '';
    ensureScriptAndRender();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetNonce]);

  if (!siteKey) return null;
  // Deliberately NOT classed `cf-turnstile` — that class is Cloudflare's
  // implicit-render marker; combined with our missing data-sitekey it made
  // the auto-scan throw before the explicit render could run.
  return <div ref={containerRef} data-testid="turnstile-field" />;
}

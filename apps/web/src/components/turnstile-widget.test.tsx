// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, act } from '@testing-library/react';
import { TurnstileField, TURNSTILE_DEFAULT_TIMEOUT_MS } from './turnstile-widget';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.getElementById('cf-turnstile-script')?.remove();
  delete window.turnstile;
});

beforeEach(() => {
  document.getElementById('cf-turnstile-script')?.remove();
  delete window.turnstile;
  // Pre-seed the script tag so the widget does not try to fetch api.js under
  // happy-dom (JS file loading is disabled there).
  const script = document.createElement('script');
  script.id = 'cf-turnstile-script';
  document.head.appendChild(script);
});

function installTurnstileApi(options?: {
  onRender?: (opts: {
    callback?: (token: string) => void;
    'error-callback'?: () => void;
    'expired-callback'?: () => void;
  }) => void;
}) {
  const widgets = new Map<string, unknown>();
  window.turnstile = {
    render: (_container, opts) => {
      const id = `w-${widgets.size + 1}`;
      widgets.set(id, opts);
      options?.onRender?.(opts);
      return id;
    },
    reset: vi.fn(),
    remove: vi.fn(),
  };
  return widgets;
}

describe('TurnstileField', () => {
  it('calls onToken when the challenge solves', async () => {
    const onToken = vi.fn();
    let challengeOpts: {
      callback?: (token: string) => void;
    } | null = null;

    installTurnstileApi({
      onRender: (opts) => {
        challengeOpts = opts;
      },
    });

    render(<TurnstileField siteKey="0xSITE" onToken={onToken} timeoutMs={0} />);

    await act(async () => {
      // Poll interval is 100ms; advance past one tick.
      await new Promise((r) => setTimeout(r, 150));
    });

    expect(challengeOpts).toBeTruthy();
    act(() => {
      challengeOpts!.callback?.('tok-1');
    });
    expect(onToken).toHaveBeenCalledWith('tok-1');
  });

  it('calls onError once when the challenge error-callback fires', async () => {
    const onError = vi.fn();
    const onToken = vi.fn();
    let challengeOpts: {
      'error-callback'?: () => void;
    } | null = null;

    installTurnstileApi({
      onRender: (opts) => {
        challengeOpts = opts;
      },
    });

    render(
      <TurnstileField siteKey="0xSITE" onToken={onToken} onError={onError} timeoutMs={0} />,
    );

    await act(async () => {
      await new Promise((r) => setTimeout(r, 150));
    });

    act(() => {
      challengeOpts!['error-callback']?.();
      challengeOpts!['error-callback']?.(); // duplicate should be ignored
    });

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onToken).toHaveBeenCalledWith(null);
  });

  it('calls onError once when no token arrives before timeout', async () => {
    vi.useFakeTimers();
    const onError = vi.fn();
    installTurnstileApi();

    render(
      <TurnstileField
        siteKey="0xSITE"
        onError={onError}
        timeoutMs={TURNSTILE_DEFAULT_TIMEOUT_MS}
      />,
    );

    // Script already "loaded" (global present) — poll renders immediately on first tick.
    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    expect(onError).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(TURNSTILE_DEFAULT_TIMEOUT_MS);
    });
    expect(onError).toHaveBeenCalledTimes(1);

    // Extra time must not re-fire.
    await act(async () => {
      vi.advanceTimersByTime(TURNSTILE_DEFAULT_TIMEOUT_MS);
    });
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('calls onExpire when the token expires', async () => {
    const onExpire = vi.fn();
    const onToken = vi.fn();
    let challengeOpts: {
      callback?: (token: string) => void;
      'expired-callback'?: () => void;
    } | null = null;

    installTurnstileApi({
      onRender: (opts) => {
        challengeOpts = opts;
      },
    });

    render(
      <TurnstileField
        siteKey="0xSITE"
        onToken={onToken}
        onExpire={onExpire}
        timeoutMs={0}
      />,
    );

    await act(async () => {
      await new Promise((r) => setTimeout(r, 150));
    });

    act(() => {
      challengeOpts!.callback?.('tok-1');
      challengeOpts!['expired-callback']?.();
    });

    expect(onToken).toHaveBeenCalledWith('tok-1');
    expect(onToken).toHaveBeenCalledWith(null);
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it('resets the widget when resetNonce bumps after mount', async () => {
    const onToken = vi.fn();
    installTurnstileApi();

    const { rerender } = render(
      <TurnstileField siteKey="0xSITE" onToken={onToken} resetNonce={0} timeoutMs={0} />,
    );

    await act(async () => {
      await new Promise((r) => setTimeout(r, 150));
    });

    const reset = window.turnstile!.reset as ReturnType<typeof vi.fn>;
    expect(reset).not.toHaveBeenCalled();

    rerender(
      <TurnstileField siteKey="0xSITE" onToken={onToken} resetNonce={1} timeoutMs={0} />,
    );

    expect(reset).toHaveBeenCalledTimes(1);
    expect(onToken).toHaveBeenCalledWith(null);
  });
});

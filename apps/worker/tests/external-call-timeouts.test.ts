/**
 * Every external HTTP call the worker makes from the outbox publisher or the
 * data-cleanup sweep must be bounded by an explicit AbortSignal.
 *
 * Node's global fetch has NO request timeout (only undici's ~300s headers/body
 * defaults, which reset on trickled bytes). The outbox publisher is
 * single-flight (`if (inFlight) return`) and publishes every background topic
 * sequentially, so one hung provider request stalls process-video, wa-outbound,
 * classify-photo, scrape-listing, import-photos and the viewing-* topics for the
 * whole product. The cleanup sweep is a 60s cron with concurrency 1, so a hung
 * teardown call silently stops post-erasure cleanup.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deliverAssistantSupportEmail } from '../src/assistant-support-email';
import { deliverViewingRequestEmail } from '../src/viewing-request-email';

/**
 * A fetch that never answers. It settles ONLY when the caller aborts it, so a
 * call site with no signal fails fast and loudly instead of stalling the suite.
 */
function hangingFetch(): typeof fetch {
  return vi.fn(
    (_input: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) {
          reject(
            new Error(
              'unbounded request: no AbortSignal was passed to the external call',
            ),
          );
          return;
        }
        signal.addEventListener('abort', () =>
          reject(
            signal.reason ??
              new DOMException('The operation was aborted', 'AbortError'),
          ),
        );
      }),
  ) as unknown as typeof fetch;
}

/** Captures the RequestInit of each call and answers 200 immediately. */
function recordingFetch(
  responses: Response[] = [],
): { impl: typeof fetch; inits: RequestInit[] } {
  const inits: RequestInit[] = [];
  let i = 0;
  const impl = vi.fn(async (_input: unknown, init?: RequestInit) => {
    inits.push(init ?? {});
    return responses[i++] ?? new Response('{}', { status: 200 });
  }) as unknown as typeof fetch;
  return { impl, inits };
}

/** The DOMException Node's fetch rejects with when AbortSignal.timeout fires. */
function timeoutRejection(): DOMException {
  return new DOMException(
    'The operation was aborted due to timeout',
    'TimeoutError',
  );
}

const viewingPayload = {
  to: 'agent@example.com',
  agentDisplayName: 'Maya',
  agentLocale: 'en' as const,
  buyerName: 'Ana',
  whenText: 'Sat, 8 Aug, 17:00',
  listingLabel: '123 Main',
  inboxHref: 'https://example.com/en/app/inbox',
};

const supportPayload = {
  escalationId: 'esc-1',
  userId: 'user-1',
  issue: 'help',
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('viewing-request email transport is bounded', () => {
  it('passes an AbortSignal to Resend', async () => {
    const { impl, inits } = recordingFetch();

    await deliverViewingRequestEmail(viewingPayload, 'vr_1', {
      fetchImpl: impl,
      apiKey: 're_test',
    });

    expect(inits).toHaveLength(1);
    expect(inits[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(inits[0]?.signal?.aborted).toBe(false);
  });

  it('aborts a hung Resend request as a clear retryable error', async () => {
    const startedAt = Date.now();
    const err = await deliverViewingRequestEmail(viewingPayload, 'vr_2', {
      fetchImpl: hangingFetch(),
      apiKey: 're_test',
      timeoutMs: 40,
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).name).toBe('Error');
    expect((err as Error).message).toMatch(/timed out after 40ms/);
    // Not a raw DOMException/TypeError leaking out of undici.
    expect(err).not.toBeInstanceOf(DOMException);
    expect(Date.now() - startedAt).toBeLessThan(5_000);
  });

  it('leaves non-abort transport errors untouched for the outbox to retry', async () => {
    const boom = new TypeError('fetch failed');
    await expect(
      deliverViewingRequestEmail(viewingPayload, 'vr_3', {
        fetchImpl: (async () => {
          throw boom;
        }) as unknown as typeof fetch,
        apiKey: 're_test',
      }),
    ).rejects.toBe(boom);
  });
});

describe('assistant-support email transport is bounded', () => {
  it('passes an AbortSignal to Resend', async () => {
    vi.stubEnv('RESEND_API_KEY', 're_test');
    vi.stubEnv('ADMIN_EMAILS', 'ops@example.com');
    const { impl, inits } = recordingFetch();

    await deliverAssistantSupportEmail(supportPayload, 'sup_1', {
      fetchImpl: impl,
      loadUserEmail: async () => null,
      markNotified: async () => {},
    });

    expect(inits).toHaveLength(1);
    expect(inits[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(inits[0]?.signal?.aborted).toBe(false);
  });

  it('aborts a hung Resend request and does not mark the escalation notified', async () => {
    vi.stubEnv('RESEND_API_KEY', 're_test');
    vi.stubEnv('ADMIN_EMAILS', 'ops@example.com');
    const markNotified = vi.fn(async () => {});
    const startedAt = Date.now();

    const err = await deliverAssistantSupportEmail(supportPayload, 'sup_2', {
      fetchImpl: hangingFetch(),
      loadUserEmail: async () => null,
      markNotified,
      timeoutMs: 40,
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).name).toBe('Error');
    expect((err as Error).message).toMatch(/timed out after 40ms/);
    expect(markNotified).not.toHaveBeenCalled();
    expect(Date.now() - startedAt).toBeLessThan(5_000);
  });
});

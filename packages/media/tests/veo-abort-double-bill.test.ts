import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Regression: hung-request aborts (poll GET, downloadVideoContent) must not let
// a first-clip failure classify as retryable. A BullMQ re-run re-submits a fresh
// BILLED Veo generation while the abandoned one can still complete server-side,
// so the abort semantics must mirror veoTimeoutError (retryable: false) once a
// single hung poll can no longer be retried inside the MAX_POLL_MS deadline.

const requestMock = vi.fn();

vi.mock('undici', async (importOriginal) => {
  const actual = await importOriginal<typeof import('undici')>();
  return {
    ...actual,
    request: (...args: unknown[]) => requestMock(...args),
  };
});

const PRIOR_KEY = process.env.OPENROUTER_API_KEY;
const PRIOR_ENDPOINT = process.env.VEO_VIDEOS_ENDPOINT;

beforeEach(() => {
  requestMock.mockReset();
  process.env.OPENROUTER_API_KEY = 'test-key';
  process.env.VEO_VIDEOS_ENDPOINT = 'https://openrouter.example/api/v1/videos';
  vi.resetModules();
});

afterEach(() => {
  vi.useRealTimers();
  if (PRIOR_KEY === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = PRIOR_KEY;
  if (PRIOR_ENDPOINT === undefined) delete process.env.VEO_VIDEOS_ENDPOINT;
  else process.env.VEO_VIDEOS_ENDPOINT = PRIOR_ENDPOINT;
});

function jsonBody(data: unknown) {
  return {
    json: async () => data,
    text: async () => JSON.stringify(data),
    arrayBuffer: async () => new ArrayBuffer(0),
  };
}

// undici surfaces AbortSignal.timeout's reason: a DOMException whose name is
// 'TimeoutError' and message is the standard abort-due-to-timeout string.
function abortTimeoutError(): Error {
  return new DOMException(
    'The operation was aborted due to timeout',
    'TimeoutError',
  ) as unknown as Error;
}

// Drive a promise that awaits fake timers (POLL_INTERVAL_MS sleep + withRetry
// backoff) to completion without waiting on the real clock.
async function runWithFakeTimers<T>(work: () => Promise<T>): Promise<T> {
  vi.useFakeTimers();
  const p = work();
  // Settle the promise: repeatedly flush pending timers between microtasks.
  const settled = p.then(
    (v) => ({ ok: true as const, v }),
    (e) => ({ ok: false as const, e }),
  );
  let done = false;
  settled.finally(() => {
    done = true;
  });
  while (!done) {
    await vi.runAllTimersAsync();
    await Promise.resolve();
  }
  const r = await settled;
  vi.useRealTimers();
  if (r.ok) return r.v;
  throw r.e;
}

describe('veo hung-request aborts fail non-retryable (double-bill guard)', () => {
  it('retries a single aborted poll GET internally and still returns the clip', async () => {
    let call = 0;
    let polls = 0;
    requestMock.mockImplementation(async (url: string) => {
      call += 1;
      if (call === 1) {
        return {
          statusCode: 202,
          body: jsonBody({
            id: 'vid_1',
            polling_url: 'https://openrouter.example/poll/vid_1',
            status: 'pending',
          }),
        };
      }
      if (String(url).includes('/poll/')) {
        polls += 1;
        if (polls === 1) throw abortTimeoutError();
        return {
          statusCode: 200,
          body: jsonBody({
            status: 'completed',
            unsigned_urls: ['https://cdn.example/file.mp4'],
          }),
        };
      }
      const bytes = Buffer.from('clip-bytes');
      return {
        statusCode: 200,
        body: {
          async arrayBuffer() {
            return bytes.buffer.slice(
              bytes.byteOffset,
              bytes.byteOffset + bytes.byteLength,
            );
          },
          async text() {
            return '';
          },
        },
      };
    });

    const { generateClip } = await import('../src/veo');
    const clip = await runWithFakeTimers(() =>
      generateClip({ prompt: 'p', imageUrl: 'https://example.com/x.jpg' }),
    );
    expect(clip.localPath).toMatch(/veo-.*\.mp4$/);
    expect(polls).toBe(2);
  });

  it('marks the error non-retryable when every poll GET aborts (exhausts retries)', async () => {
    let call = 0;
    requestMock.mockImplementation(async (url: string) => {
      call += 1;
      if (call === 1) {
        return {
          statusCode: 202,
          body: jsonBody({
            id: 'vid_1',
            polling_url: 'https://openrouter.example/poll/vid_1',
            status: 'pending',
          }),
        };
      }
      if (String(url).includes('/poll/')) throw abortTimeoutError();
      throw new Error('unexpected non-poll request');
    });

    const { generateClip } = await import('../src/veo');
    let caught: unknown;
    try {
      await runWithFakeTimers(() =>
        generateClip({ prompt: 'p', imageUrl: 'https://example.com/x.jpg' }),
      );
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as { retryable?: boolean }).retryable).toBe(false);
  });

  it('marks a hung generateClip submit abort non-retryable', async () => {
    requestMock.mockImplementation(async () => {
      throw abortTimeoutError();
    });

    const { generateClip } = await import('../src/veo');
    let caught: unknown;
    try {
      await generateClip({ prompt: 'p', imageUrl: 'https://example.com/x.jpg' });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as { retryable?: boolean }).retryable).toBe(false);
    expect(requestMock).toHaveBeenCalledTimes(1);
  });

  it('marks a downloadVideoContent abort non-retryable', async () => {
    requestMock.mockImplementation(async () => {
      throw abortTimeoutError();
    });

    const { downloadVideoContent } = await import('../src/veo');
    let caught: unknown;
    try {
      await downloadVideoContent('https://cdn.example/file.mp4');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as { retryable?: boolean }).retryable).toBe(false);
  });

  it('keeps polling through 5xx and marks a failed download non-retryable', async () => {
    let polls = 0;
    requestMock.mockImplementation(async (url: string, opts?: { method?: string }) => {
      if (opts?.method === 'POST') {
        return {
          statusCode: 202,
          body: jsonBody({ id: 'vid_1', polling_url: 'https://openrouter.example/poll/vid_1' }),
        };
      }
      if (String(url).includes('/poll/')) {
        polls += 1;
        // More consecutive 5xx than one poll's own retry budget (3).
        if (polls <= 4) return { statusCode: 503, body: jsonBody('busy') };
        return {
          statusCode: 200,
          body: jsonBody({
            status: 'completed',
            unsigned_urls: ['https://cdn.example/file.mp4'],
          }),
        };
      }
      return { statusCode: 403, body: jsonBody('expired') };
    });

    const { generateClip } = await import('../src/veo');
    let caught: unknown;
    try {
      await runWithFakeTimers(() =>
        generateClip({ prompt: 'p', imageUrl: 'https://example.com/x.jpg' }),
      );
    } catch (e) {
      caught = e;
    }
    expect(polls).toBe(5);
    expect((caught as Error).message).toMatch(/video download 403/);
    expect((caught as { retryable?: boolean }).retryable).toBe(false);
  });
});

import { describe, it, expect, afterAll, beforeEach, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { AddressInfo } from 'node:net';

// H9: three post-billing Veo failure paths used to throw plain Errors. On the
// first clip, process-video.ts classifies plain errors as retryable
// (`!clipsDone`), so BullMQ (attempts:3) re-runs processVideo and re-submits
// (re-bills) each time — a silent ~$1.44+/video margin leak. These paths must
// carry `retryable: false` like veoTimeoutError / hung-poll / hung-download.
describe('generateClip post-billing failures are non-retryable (H9)', () => {
  const servers: Server[] = [];
  const PRIOR_KEY = process.env.OPENROUTER_API_KEY;
  const PRIOR_ENDPOINT = process.env.VEO_VIDEOS_ENDPOINT;

  afterAll(() => {
    servers.forEach((s) => s.close());
    if (PRIOR_KEY === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = PRIOR_KEY;
    if (PRIOR_ENDPOINT === undefined) delete process.env.VEO_VIDEOS_ENDPOINT;
    else process.env.VEO_VIDEOS_ENDPOINT = PRIOR_ENDPOINT;
  });

  beforeEach(() => {
    vi.resetModules();
    process.env.OPENROUTER_API_KEY = 'test-key';
  });

  function listen(handler: Parameters<typeof createServer>[1]): Promise<string> {
    return new Promise((resolve) => {
      const srv = createServer(handler);
      servers.push(srv);
      srv.listen(0, '127.0.0.1', () => {
        const { port } = srv.address() as AddressInfo;
        resolve(`http://127.0.0.1:${port}`);
      });
    });
  }

  async function loadGenerateClip() {
    return (await import('../src/veo')).generateClip;
  }

  async function catchGenerateClipError(opts: {
    prompt: string;
    imageUrl: string;
  }): Promise<Error & { retryable?: boolean }> {
    const generateClip = await loadGenerateClip();
    try {
      await generateClip(opts);
      throw new Error('expected generateClip to reject');
    } catch (err) {
      return err as Error & { retryable?: boolean };
    }
  }

  it('marks a 200 submit body with error non-retryable (already billed)', async () => {
    // OpenRouter can accept+bill the job and still return HTTP 200 with an
    // error payload. A plain throw here was retryable → BullMQ re-billed.
    const base = await listen((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: { message: 'model overloaded after accept' },
        }),
      );
    });

    process.env.VEO_VIDEOS_ENDPOINT = base;
    const caught = await catchGenerateClipError({
      prompt: 'p',
      imageUrl: 'https://example.com/x.jpg',
    });

    expect(caught.message).toMatch(/video submit error/i);
    expect(caught.retryable).toBe(false);
  });

  it('marks a 200 submit missing polling_url/id non-retryable', async () => {
    const base = await listen((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      // Accepted (200) but no way to poll — job may already be billed server-side.
      res.end(JSON.stringify({ status: 'pending' }));
    });

    process.env.VEO_VIDEOS_ENDPOINT = base;
    const caught = await catchGenerateClipError({
      prompt: 'p',
      imageUrl: 'https://example.com/x.jpg',
    });

    expect(caught.message).toMatch(/missing polling_url/i);
    expect(caught.retryable).toBe(false);
  });

  it('marks a poll failed/error status non-retryable (generation already billed)', async () => {
    let pollHits = 0;
    // Resolve base URL after listen, then close over it for polling_url.
    let base = '';
    base = await listen((req, res) => {
      if (req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'job-1',
            polling_url: `${base}/job-1`,
          }),
        );
        return;
      }
      pollHits += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'failed',
          error: { message: 'safety filter' },
        }),
      );
    });

    process.env.VEO_VIDEOS_ENDPOINT = base;
    // POLL_INTERVAL_MS is 8s — advance fake timers so we don't wait wall clock.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const generateClip = await loadGenerateClip();
      const pending = generateClip({
        prompt: 'p',
        imageUrl: 'https://example.com/x.jpg',
      });
      await vi.advanceTimersByTimeAsync(9_000);
      let caught: (Error & { retryable?: boolean }) | undefined;
      try {
        await pending;
      } catch (err) {
        caught = err as Error & { retryable?: boolean };
      }
      expect(caught).toBeDefined();
      expect(caught!.message).toMatch(/video generation failed/i);
      expect(caught!.retryable).toBe(false);
      expect(pollHits).toBeGreaterThanOrEqual(1);
    } finally {
      vi.useRealTimers();
    }
  }, 20_000);
});

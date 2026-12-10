import { describe, it, expect, afterAll, beforeEach, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { AddressInfo } from 'node:net';

// M7: the Veo submit POST is NON-idempotent — it bills the moment OpenRouter
// accepts it. It used to be wrapped in withRetry, so a post-accept network blip
// (e.g. a 5xx on a *resent* request, or an ECONNRESET) re-POSTed and double
// billed. generateClip must issue the submit EXACTLY ONCE — a transient error
// after acceptance must surface, never silently resubmit — and must bound a hung
// submit with an AbortSignal timeout.
describe('generateClip submit idempotency (M7)', () => {
  const servers: Server[] = [];
  const PRIOR_KEY = process.env.OPENROUTER_API_KEY;
  const PRIOR_ENDPOINT = process.env.VEO_VIDEOS_ENDPOINT;
  const PRIOR_TIMEOUT = process.env.VEO_SUBMIT_TIMEOUT_MS;

  afterAll(() => {
    servers.forEach((s) => s.close());
    if (PRIOR_KEY === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = PRIOR_KEY;
    if (PRIOR_ENDPOINT === undefined) delete process.env.VEO_VIDEOS_ENDPOINT;
    else process.env.VEO_VIDEOS_ENDPOINT = PRIOR_ENDPOINT;
    if (PRIOR_TIMEOUT === undefined) delete process.env.VEO_SUBMIT_TIMEOUT_MS;
    else process.env.VEO_SUBMIT_TIMEOUT_MS = PRIOR_TIMEOUT;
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

  // env.ts parses process.env once at module load, so re-import veo after the
  // key is set (vi.resetModules in beforeEach) to get a fresh env snapshot.
  async function loadGenerateClip() {
    return (await import('../src/veo')).generateClip;
  }

  it('issues the submit POST exactly once when the submit itself 5xxs (no retry-resubmit)', async () => {
    // The submit POST is non-idempotent: a 5xx may arrive AFTER OpenRouter has
    // already accepted+billed the job. The pre-M7 code wrapped this POST in
    // withRetry and threw a RetryableError on statusCode>=500, so a 5xx here
    // re-issued the POST (submitCount->2+) and double-billed. The fix issues the
    // submit exactly once: the 5xx surfaces immediately, submitCount stays 1.
    //
    // This is the assertion that actually distinguishes fixed from broken —
    // restoring the buggy withRetry+RetryableError path makes submitCount === 3
    // (DEFAULTS.maxAttempts), failing this test. Returning 5xx on the FIRST POST
    // (not a later "resent" one) is essential: a 202-first server never trips
    // withRetry on the submit, so it can't catch the regression.
    let submitCount = 0;
    const base = await listen((req, res) => {
      if (req.method === 'POST') {
        submitCount += 1;
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('upstream-5xx-after-possible-accept');
        return;
      }
      // No poll should ever happen — the submit failed before a polling_url
      // existed. Guard against an accidental success path.
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'failed', error: 'unexpected-poll' }));
    });

    process.env.VEO_VIDEOS_ENDPOINT = base;
    const generateClip = await loadGenerateClip();

    await expect(
      generateClip({ prompt: 'p', imageUrl: 'https://example.com/x.jpg' }),
    ).rejects.toThrow(/video submit 500/);

    expect(submitCount).toBe(1);
  });

  it('aborts a hung submit via an AbortSignal timeout', async () => {
    // Server accepts the connection but never responds → the submit hangs and
    // must be aborted by the timeout (not block forever).
    const base = await listen(() => {
      /* intentionally never respond */
    });

    process.env.VEO_VIDEOS_ENDPOINT = base;
    process.env.VEO_SUBMIT_TIMEOUT_MS = '300';
    const generateClip = await loadGenerateClip();

    await expect(
      generateClip({ prompt: 'p', imageUrl: 'https://example.com/x.jpg' }),
    ).rejects.toThrow();
  }, 10_000);
});

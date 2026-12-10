/**
 * Regression: rate-limiting must fail OPEN *quickly* when Redis is
 * unreachable, not block the request. The old client config
 * (`maxRetriesPerRequest: null`, offline queue on) queued commands forever, so
 * any rate-limited route (geocode, import-from-url, contact form) hung until
 * the browser timed out. This pins the fast-fail behaviour.
 */
import { describe, it, expect, beforeAll } from 'vitest';

// Point the limiter at a port nothing listens on, BEFORE the module reads env.
const DEAD_REDIS = 'redis://127.0.0.1:6399';

let checkRateLimit: typeof import('@/lib/rate-limit').checkRateLimit;

beforeAll(async () => {
  process.env.REDIS_URL = DEAD_REDIS;
  // Import after setting env so the module's env snapshot uses the dead URL.
  ({ checkRateLimit } = await import('@/lib/rate-limit'));
});

describe('checkRateLimit with an unreachable Redis', () => {
  it('fails open (allowed) and returns in well under the old hang time', async () => {
    const start = Date.now();
    const result = await checkRateLimit(`failopen-${Math.random()}`, 5, 60);
    const elapsed = Date.now() - start;

    expect(result.allowed).toBe(true);
    // Old behaviour hung indefinitely; the fix must resolve in ~1s. Allow
    // generous headroom for CI while still proving it doesn't hang.
    expect(elapsed).toBeLessThan(4000);
  });

  it('stays fast on a second call too (no per-call connect stall)', async () => {
    const start = Date.now();
    const result = await checkRateLimit(`failopen-${Math.random()}`, 5, 60);
    expect(result.allowed).toBe(true);
    expect(Date.now() - start).toBeLessThan(4000);
  });

  it('denies a single key that floods fail-open (credit-drain guard during outage)', async () => {
    // One attacker hammering ONE agent while Redis is down must not get
    // unlimited paid AI turns. Past the per-key burst ceiling the key is denied,
    // even though Redis is still unreachable.
    const key = 'failopen-burst-fixed-key';
    let lastAllowed = true;
    for (let i = 0; i < 35; i++) {
      lastAllowed = (await checkRateLimit(key, 5, 60)).allowed;
    }
    expect(lastAllowed).toBe(false);
  });

  it('still fails OPEN for other keys during the same outage (no global lockout)', async () => {
    // The burst guard is per-key: a genuine outage spreads fail-opens across
    // many keys, so legitimate users on untouched keys are unaffected.
    const result = await checkRateLimit(`failopen-fresh-${Math.random()}`, 5, 60);
    expect(result.allowed).toBe(true);
  });

  // SEC-06: paid public surfaces fail closed on Redis error.
  it('fails CLOSED for listing-chat keys', async () => {
    const result = await checkRateLimit(`listing-chat:1.2.3.4`, 10, 60);
    expect(result.allowed).toBe(false);
  });

  it('fails CLOSED for viewing-book keys', async () => {
    const result = await checkRateLimit(`viewing-book:agent:xyz`, 5, 3600);
    expect(result.allowed).toBe(false);
  });
});

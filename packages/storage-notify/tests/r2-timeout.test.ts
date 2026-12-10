import { describe, it, expect, beforeEach, afterEach } from 'vitest';

// T2-r2-timeout (HIGH): the R2/S3 client must be constructed with a bounded
// requestHandler (connection + request timeout). Without it, a hung R2 upload
// runs AFTER the Veo + ElevenLabs spend, keeps the worker process alive, and
// BullMQ renews the job lock forever — the job never fails/refunds and pins a
// concurrency slot. We assert the constructed S3Client carries a NodeHttpHandler
// whose connectionTimeout / requestTimeout are finite + bounded, so reverting
// the fix (a plain `new S3Client({...})` with no requestHandler) fails here.

describe('r2 S3Client bounded requestHandler timeouts', () => {
  const KEYS = [
    'R2_ACCOUNT_ID',
    'R2_ACCESS_KEY_ID',
    'R2_SECRET_ACCESS_KEY',
    'R2_CONNECTION_TIMEOUT_MS',
    'R2_REQUEST_TIMEOUT_MS',
  ] as const;
  const origEnv: Record<string, string | undefined> = {};
  for (const k of KEYS) origEnv[k] = process.env[k];

  beforeEach(() => {
    // env.ts parses process.env once at module load, but R2 credentials are read
    // off `env` at call time only to *gate* the dev fallback — the client()
    // factory builds the same S3Client regardless. Set real-looking creds so the
    // factory path is the configured one.
    process.env.R2_ACCOUNT_ID = 'acct';
    process.env.R2_ACCESS_KEY_ID = 'key';
    process.env.R2_SECRET_ACCESS_KEY = 'secret';
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('constructs the S3Client with a NodeHttpHandler carrying bounded timeouts', async () => {
    const r2 = await import('../src/r2');
    const c = r2.client();

    const handler = c.config.requestHandler as {
      configProvider?: Promise<{
        connectionTimeout?: number;
        requestTimeout?: number;
      }>;
    };
    expect(handler.configProvider).toBeDefined();

    const cfg = await handler.configProvider!;
    expect(typeof cfg.connectionTimeout).toBe('number');
    expect(typeof cfg.requestTimeout).toBe('number');
    expect(cfg.connectionTimeout).toBeGreaterThan(0);
    expect(cfg.requestTimeout).toBeGreaterThan(0);
    // Bounded — not Infinity / absurdly large.
    expect(Number.isFinite(cfg.connectionTimeout!)).toBe(true);
    expect(Number.isFinite(cfg.requestTimeout!)).toBe(true);
    expect(cfg.connectionTimeout!).toBeLessThanOrEqual(60_000);
    expect(cfg.requestTimeout!).toBeLessThanOrEqual(120_000);
  });
});

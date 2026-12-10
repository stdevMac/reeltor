import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// D-a (H8): deleteObject / deleteObjects must purge the object from storage.
// We exercise the local-fs dev fallback (R2 unconfigured) so the test needs no
// Cloudflare credentials. The local fallback writes/reads under <repo>/.local-r2,
// so we round-trip put → exists(true) → delete → exists(false).

describe('r2 deleteObject / deleteObjects (local-fs dev fallback)', () => {
  const origEnv: Record<string, string | undefined> = {};
  for (const k of ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY']) {
    origEnv[k] = process.env[k];
  }

  beforeEach(() => {
    // Force the unconfigured/dev path.
    delete process.env.R2_ACCOUNT_ID;
    delete process.env.R2_ACCESS_KEY_ID;
    delete process.env.R2_SECRET_ACCESS_KEY;
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('deleteObject removes a previously-put object', async () => {
    const r2 = await import('../src/r2');
    const key = `test-delete/${Date.now()}-${Math.random().toString(36).slice(2)}.txt`;
    await r2.putObject(key, Buffer.from('hello'), 'text/plain');
    expect(await r2.objectExists(key)).toBe(true);

    await r2.deleteObject(key);
    expect(await r2.objectExists(key)).toBe(false);
  });

  it('deleteObject on a missing key is a no-op (no throw)', async () => {
    const r2 = await import('../src/r2');
    const key = `test-delete/missing-${Date.now()}.txt`;
    await expect(r2.deleteObject(key)).resolves.toBeUndefined();
  });

  it('deleteObject ignores null/undefined/empty keys', async () => {
    const r2 = await import('../src/r2');
    await expect(r2.deleteObject(null)).resolves.toBeUndefined();
    await expect(r2.deleteObject(undefined)).resolves.toBeUndefined();
    await expect(r2.deleteObject('')).resolves.toBeUndefined();
  });

  it('deleteObjects removes every key and skips nullish entries', async () => {
    const r2 = await import('../src/r2');
    const a = `test-delete/${Date.now()}-a.txt`;
    const b = `test-delete/${Date.now()}-b.txt`;
    await r2.putObject(a, Buffer.from('a'), 'text/plain');
    await r2.putObject(b, Buffer.from('b'), 'text/plain');

    await r2.deleteObjects([a, null, undefined, '', b]);

    expect(await r2.objectExists(a)).toBe(false);
    expect(await r2.objectExists(b)).toBe(false);
  });
});

import { rm } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const s3ClientConstructor = vi.hoisted(() => vi.fn());

vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: s3ClientConstructor,
  PutObjectCommand: class {},
  GetObjectCommand: class {},
  HeadObjectCommand: class {},
  DeleteObjectCommand: class {},
}));

const LOCAL_TEST_ROOT = fileURLToPath(
  new URL('../../../.local-r2/r2-offline/', import.meta.url),
);
const createdLocalPaths = new Set<string>();

function trackLocalObject(key: string): void {
  const path = resolve(LOCAL_TEST_ROOT, key.replace(/^r2-offline\//, ''));
  const rel = relative(LOCAL_TEST_ROOT, path);
  if (!rel || rel.startsWith('..') || rel.includes('\\')) {
    throw new Error(`Refusing to track unsafe local R2 test path: ${path}`);
  }
  createdLocalPaths.add(path);
}

describe('R2 test storage isolation', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalAllowRemoteTests = process.env.R2_ALLOW_REMOTE_TESTS;

  beforeEach(() => {
    vi.resetModules();
    vi.doMock('../src/env', () => ({
      env: {
        R2_ENDPOINT: 'http://127.0.0.1:9000',
        R2_ACCOUNT_ID: 'ambient-account',
        R2_ACCESS_KEY_ID: 'ambient-key',
        R2_SECRET_ACCESS_KEY: 'ambient-secret',
        R2_BUCKET: 'reeltor-test',
      },
    }));
    process.env.NODE_ENV = 'test';
    delete process.env.R2_ALLOW_REMOTE_TESTS;
    s3ClientConstructor.mockClear();
  });

  afterEach(async () => {
    for (const path of createdLocalPaths) {
      const rel = relative(LOCAL_TEST_ROOT, path);
      if (!rel || rel.startsWith('..') || rel.includes('\\')) {
        throw new Error(`Refusing to delete unsafe local R2 test path: ${path}`);
      }
      await rm(path, { force: true });
    }
    createdLocalPaths.clear();
    vi.doUnmock('../src/env');
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    if (originalAllowRemoteTests === undefined) {
      delete process.env.R2_ALLOW_REMOTE_TESTS;
    } else {
      process.env.R2_ALLOW_REMOTE_TESTS = originalAllowRemoteTests;
    }
  });

  it('chooses local storage in tests despite configured credentials', async () => {
    const { resolveR2Mode } = await import('../src/r2');
    expect(
      resolveR2Mode({
        NODE_ENV: 'test',
        R2_ACCOUNT_ID: 'ambient-account',
        R2_ACCESS_KEY_ID: 'ambient-key',
        R2_SECRET_ACCESS_KEY: 'ambient-secret',
      }),
    ).toBe('local');
  });

  it('allows remote storage in tests only through the explicit opt-in', async () => {
    const { resolveR2Mode } = await import('../src/r2');
    expect(
      resolveR2Mode({
        NODE_ENV: 'test',
        R2_ALLOW_REMOTE_TESTS: '1',
        R2_ACCOUNT_ID: 'ambient-account',
        R2_ACCESS_KEY_ID: 'ambient-key',
        R2_SECRET_ACCESS_KEY: 'ambient-secret',
      }),
    ).toBe('remote');
  });

  it('reads local head metadata and size without constructing an S3 client', async () => {
    const r2 = await import('../src/r2');
    const key = `r2-offline/${Date.now()}-${Math.random().toString(36).slice(2)}.txt`;
    trackLocalObject(key);

    await r2.putObject(key, Buffer.from('offline'), 'text/plain');

    await expect(r2.headObject(key)).resolves.toMatchObject({ sizeBytes: 7 });
    await expect(r2.getObjectSize(key)).resolves.toBe(7);
    expect(s3ClientConstructor).not.toHaveBeenCalled();
  });
});

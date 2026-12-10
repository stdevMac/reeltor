import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chooseSeedStorage, writeSeedAsset } from './seed-storage';

describe('chooseSeedStorage', () => {
  it('uses local storage when R2 credentials exist without explicit opt-in', () => {
    expect(chooseSeedStorage({
      R2_ACCOUNT_ID: 'account',
      R2_ACCESS_KEY_ID: 'key',
      R2_SECRET_ACCESS_KEY: 'secret',
    })).toBe('local');
  });

  it('uses local storage when remote opt-in exists without complete credentials', () => {
    expect(chooseSeedStorage({ REELTOR_SEED_REMOTE_R2: '1', R2_ACCOUNT_ID: 'account' })).toBe('local');
  });

  it('uses remote storage only with explicit opt-in and complete credentials', () => {
    expect(chooseSeedStorage({
      REELTOR_SEED_REMOTE_R2: '1',
      R2_ACCOUNT_ID: 'account',
      R2_ACCESS_KEY_ID: 'key',
      R2_SECRET_ACCESS_KEY: 'secret',
    })).toBe('remote');
  });

  it('rejects blank or whitespace-only credentials', () => {
    expect(chooseSeedStorage({
      REELTOR_SEED_REMOTE_R2: '1',
      R2_ACCOUNT_ID: '  ',
      R2_ACCESS_KEY_ID: '\t',
      R2_SECRET_ACCESS_KEY: '\n',
    })).toBe('local');
  });

  it('accepts complete credentials after trimming surrounding whitespace', () => {
    expect(chooseSeedStorage({
      REELTOR_SEED_REMOTE_R2: '1',
      R2_ACCOUNT_ID: ' account ',
      R2_ACCESS_KEY_ID: ' key ',
      R2_SECRET_ACCESS_KEY: ' secret ',
    })).toBe('remote');
  });
});

describe('writeSeedAsset', () => {
  let localRoot: string;
  let cleanupRoot: string;

  afterEach(async () => {
    if (cleanupRoot) await rm(cleanupRoot, { recursive: true, force: true });
  });

  async function makeLocalRoot(): Promise<string> {
    cleanupRoot = await mkdtemp(join(tmpdir(), 'reeltor-seed-storage-'));
    return join(cleanupRoot, '.local-r2');
  }

  it('keeps a fake-credential seed local without calling the remote writer', async () => {
    localRoot = await makeLocalRoot();
    const remoteWrite = vi.fn();
    const mode = chooseSeedStorage({
      R2_ACCOUNT_ID: 'fake-account',
      R2_ACCESS_KEY_ID: 'fake-key',
      R2_SECRET_ACCESS_KEY: 'fake-secret',
    });

    await writeSeedAsset({
      mode,
      localRoot,
      key: 'seed/listings/demo/photo.png',
      body: Buffer.from('local-seed-asset'),
      remoteWrite,
    });

    expect(remoteWrite).not.toHaveBeenCalled();
    await expect(readFile(join(localRoot, 'seed/listings/demo/photo.png'), 'utf8')).resolves.toBe('local-seed-asset');
  });

  it.each(['../escaped.png', 'nested/../../escaped.png'])(
    'rejects destination path outside the local root: %s',
    async (key) => {
      localRoot = await makeLocalRoot();
      await expect(writeSeedAsset({
        mode: 'local',
        localRoot,
        key,
        body: Buffer.from('do-not-write'),
        remoteWrite: vi.fn(),
      })).rejects.toThrow(/destination path/i);
    },
  );

  it('rejects an absolute destination path even when it names a disposable location', async () => {
    localRoot = await makeLocalRoot();
    await expect(writeSeedAsset({
      mode: 'local',
      localRoot,
      key: join(localRoot, 'absolute.png'),
      body: Buffer.from('do-not-write'),
      remoteWrite: vi.fn(),
    })).rejects.toThrow(/destination path/i);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSeedAssetUploader } from './seed';

describe('seed asset upload path', () => {
  let root: string;

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  it('uses local storage for fake R2 credentials unless remote seeding is explicitly enabled', async () => {
    root = await mkdtemp(join(tmpdir(), 'reeltor-seed-integration-'));
    const assetsDir = join(root, 'seed-assets');
    const localRoot = join(root, '.local-r2');
    await mkdir(assetsDir, { recursive: true });
    await writeFile(join(assetsDir, 'avatar.png'), 'seed-avatar', { encoding: 'utf8', flush: true });
    const createR2Client = vi.fn();
    const send = vi.fn();

    const uploadFile = createSeedAssetUploader({
      environment: {
        R2_ACCOUNT_ID: 'fake-account',
        R2_ACCESS_KEY_ID: 'fake-key',
        R2_SECRET_ACCESS_KEY: 'fake-secret',
      },
      assetsDir,
      localRoot,
      createR2Client,
      putObject: send,
    });

    await uploadFile('avatar.png', 'seed/avatars/demo.png');

    expect(createR2Client).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    await expect(readFile(join(localRoot, 'seed/avatars/demo.png'), 'utf8')).resolves.toBe('seed-avatar');
  });

  it('uses the remote path only with explicit opt-in and complete credentials', async () => {
    root = await mkdtemp(join(tmpdir(), 'reeltor-seed-integration-'));
    const assetsDir = join(root, 'seed-assets');
    await mkdir(assetsDir, { recursive: true });
    await writeFile(join(assetsDir, 'avatar.png'), 'seed-avatar');
    const client = { send: vi.fn() };
    const createR2Client = vi.fn(() => client);
    const putObject = vi.fn();
    const environment = {
      REELTOR_SEED_REMOTE_R2: '1',
      R2_ACCOUNT_ID: ' injected-account ',
      R2_ACCESS_KEY_ID: ' injected-key ',
      R2_SECRET_ACCESS_KEY: ' injected-secret ',
      R2_BUCKET: ' injected-bucket ',
    };

    const uploadFile = createSeedAssetUploader({
      environment,
      assetsDir,
      localRoot: join(root, '.local-r2'),
      createR2Client,
      putObject,
    });

    await uploadFile('avatar.png', 'seed/avatars/demo.png');

    expect(createR2Client).toHaveBeenCalledWith({
      accountId: 'injected-account',
      accessKeyId: 'injected-key',
      secretAccessKey: 'injected-secret',
    });
    expect(putObject).toHaveBeenCalledWith(client, expect.objectContaining({ Bucket: 'injected-bucket' }));
  });

  it('stays local when explicit opt-in has incomplete credentials', async () => {
    root = await mkdtemp(join(tmpdir(), 'reeltor-seed-integration-'));
    const assetsDir = join(root, 'seed-assets');
    const localRoot = join(root, '.local-r2');
    await mkdir(assetsDir, { recursive: true });
    await writeFile(join(assetsDir, 'avatar.png'), 'seed-avatar');
    const createR2Client = vi.fn();
    const putObject = vi.fn();

    const uploadFile = createSeedAssetUploader({
      environment: {
        REELTOR_SEED_REMOTE_R2: '1',
        R2_ACCOUNT_ID: 'fake-account',
        R2_ACCESS_KEY_ID: '   ',
        R2_SECRET_ACCESS_KEY: 'fake-secret',
      },
      assetsDir,
      localRoot,
      createR2Client,
      putObject,
    });

    await uploadFile('avatar.png', 'seed/avatars/demo.png');

    expect(createR2Client).not.toHaveBeenCalled();
    expect(putObject).not.toHaveBeenCalled();
    await expect(readFile(join(localRoot, 'seed/avatars/demo.png'), 'utf8')).resolves.toBe('seed-avatar');
  });

  it.each(['../outside.png', 'nested/../../outside.png'])(
    'rejects source traversal outside seed-assets: %s',
    async (sourcePath) => {
      root = await mkdtemp(join(tmpdir(), 'reeltor-seed-integration-'));
      const assetsDir = join(root, 'seed-assets');
      await mkdir(assetsDir, { recursive: true });
      await writeFile(join(root, 'outside.png'), 'outside');
      const uploadFile = createSeedAssetUploader({ assetsDir, localRoot: join(root, '.local-r2') });

      await expect(uploadFile(sourcePath, 'seed/safe.png')).rejects.toThrow(/source path/i);
    },
  );

  it('rejects an absolute source path outside seed-assets', async () => {
    root = await mkdtemp(join(tmpdir(), 'reeltor-seed-integration-'));
    const assetsDir = join(root, 'seed-assets');
    const outsidePath = join(root, 'outside.png');
    await mkdir(assetsDir, { recursive: true });
    await writeFile(outsidePath, 'outside');
    const uploadFile = createSeedAssetUploader({ assetsDir, localRoot: join(root, '.local-r2') });

    await expect(uploadFile(outsidePath, 'seed/safe.png')).rejects.toThrow(/source path/i);
  });

  it.each(['../escaped.png', 'nested/../../escaped.png'])(
    'rejects destination traversal outside .local-r2: %s',
    async (key) => {
      root = await mkdtemp(join(tmpdir(), 'reeltor-seed-integration-'));
      const assetsDir = join(root, 'seed-assets');
      await mkdir(assetsDir, { recursive: true });
      await writeFile(join(assetsDir, 'avatar.png'), 'seed-avatar');
      const uploadFile = createSeedAssetUploader({ assetsDir, localRoot: join(root, '.local-r2') });

      await expect(uploadFile('avatar.png', key)).rejects.toThrow(/destination path/i);
    },
  );
});

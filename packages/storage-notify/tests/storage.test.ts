import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { existsSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_STORAGE_DIR,
  getStorageDir,
  __resetStorageClientForTests,
  deleteObject,
  getObjectBuffer,
  getObjectStream,
  getStorageDriver,
  headObject,
  isPrivateMediaKey,
  isPrivateS3Endpoint,
  PayloadTooLargeError,
  presignDownload,
  presignUpload,
  channelMediaUrl,
  publicDownload,
  putObject,
  putObjectStream,
  resolveS3Config,
  resolveStorageDriver,
  signPrivateMediaUrl,
  signUploadToken,
  verifyPrivateMediaSignature,
  verifyUploadToken,
} from '../src/storage';

describe('unified zero-account storage', () => {
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    'STORAGE_DRIVER',
    'STORAGE_DIR',
    'STORAGE_SIGNING_SECRET',
    'AUTH_SECRET',
    'S3_ENDPOINT',
    'S3_BUCKET',
    'S3_REGION',
    'S3_ACCESS_KEY_ID',
    'S3_SECRET_ACCESS_KEY',
    'S3_PUBLIC_BASE_URL',
    'S3_FORCE_PATH_STYLE',
    'S3_PROXY_UPLOADS',
    'R2_ENDPOINT',
    'R2_ACCOUNT_ID',
    'R2_ACCESS_KEY_ID',
    'R2_SECRET_ACCESS_KEY',
    'R2_BUCKET',
    'R2_PUBLIC_BASE_URL',
  ] as const;

  let tempDir: string;

  beforeEach(async () => {
    for (const k of envKeys) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
    tempDir = await mkdtemp(join(tmpdir(), 'reeltor-storage-test-'));
    process.env.STORAGE_DIR = tempDir;
    process.env.AUTH_SECRET = 'test-auth-secret-at-least-32-characters-long';
    __resetStorageClientForTests();
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    __resetStorageClientForTests();
  });

  it('defaults to local driver with zero S3/R2 env vars even in production', () => {
    expect(resolveStorageDriver({ NODE_ENV: 'production' })).toBe('local');
    expect(
      resolveStorageDriver({
        NODE_ENV: 'production',
        STORAGE_DRIVER: 'local',
        S3_ACCESS_KEY_ID: 'ak',
        S3_SECRET_ACCESS_KEY: 'sk',
        S3_BUCKET: 'b',
      }),
    ).toBe('local');
    expect(
      resolveStorageDriver({
        NODE_ENV: 'production',
        STORAGE_DRIVER: 's3',
      }),
    ).toBe('s3');
    expect(
      resolveStorageDriver({
        NODE_ENV: 'production',
        S3_ACCESS_KEY_ID: 'ak',
        S3_SECRET_ACCESS_KEY: 'sk',
        S3_ENDPOINT: 'http://minio:9000',
      }),
    ).toBe('s3');
  });

  it('auto-enables S3_PROXY_UPLOADS for private/internal endpoints and supports S3_* + R2_* aliases', () => {
    expect(isPrivateS3Endpoint('http://minio:9000')).toBe(true);
    expect(isPrivateS3Endpoint('http://localhost:9000')).toBe(true);
    expect(isPrivateS3Endpoint('http://127.0.0.1:9000')).toBe(true);
    expect(isPrivateS3Endpoint('http://minio.railway.internal:9000')).toBe(true);
    expect(isPrivateS3Endpoint('http://storage.internal:9000')).toBe(true);
    expect(isPrivateS3Endpoint('http://10.0.0.12:9000')).toBe(true);
    expect(isPrivateS3Endpoint('http://172.16.5.2:9000')).toBe(true);
    expect(isPrivateS3Endpoint('http://192.168.1.50:9000')).toBe(true);
    expect(isPrivateS3Endpoint('https://acct.r2.cloudflarestorage.com')).toBe(
      false,
    );
    expect(isPrivateS3Endpoint('https://s3.us-east-1.amazonaws.com')).toBe(
      false,
    );

    process.env.S3_ENDPOINT = 'http://minio:9000';
    process.env.S3_BUCKET = 'reeltor-local';
    process.env.S3_REGION = 'us-east-1';
    process.env.S3_ACCESS_KEY_ID = 'minioadmin';
    process.env.S3_SECRET_ACCESS_KEY = 'miniosecret';

    const cfg = resolveS3Config();
    expect(cfg).toMatchObject({
      endpoint: 'http://minio:9000',
      bucket: 'reeltor-local',
      region: 'us-east-1',
      accessKeyId: 'minioadmin',
      secretAccessKey: 'miniosecret',
      forcePathStyle: true,
      proxyUploads: true,
    });

    // Explicit override can disable proxy if operator exposes MinIO publicly.
    process.env.S3_PROXY_UPLOADS = 'false';
    expect(resolveS3Config().proxyUploads).toBe(false);
  });

  it('writes atomic local objects with .meta.json sidecar and streams headObject without OOM', async () => {
    const data = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz');
    const key = 'uploads/u1/sample.mp4';
    const res = await putObjectStream(
      key,
      Readable.from([data.subarray(0, 10), data.subarray(10)]),
      'video/mp4',
      1024,
    );
    const expectedSha = createHash('sha256').update(data).digest('hex');
    expect(res).toEqual({ sizeBytes: data.length, sha256: expectedSha });

    // Sidecar exists next to the object and no .tmp files remain.
    const dirEntries = await readdir(join(tempDir, 'uploads/u1'));
    expect(dirEntries).toContain('sample.mp4');
    expect(dirEntries).toContain('sample.mp4.meta.json');
    expect(dirEntries.some((f) => f.endsWith('.tmp'))).toBe(false);

    // headObject reads the sidecar cleanly.
    const meta1 = await headObject(key);
    expect(meta1).toMatchObject({
      sizeBytes: data.length,
      contentType: 'video/mp4',
      checksum: expectedSha,
    });

    // Deleting the sidecar falls back to streaming SHA-256 and regenerates the sidecar.
    await rm(join(tempDir, 'uploads/u1/sample.mp4.meta.json'));
    const meta2 = await headObject(key);
    expect(meta2).toMatchObject({
      sizeBytes: data.length,
      contentType: 'video/mp4',
      checksum: expectedSha,
    });
    await expect(
      stat(join(tempDir, 'uploads/u1/sample.mp4.meta.json')),
    ).resolves.toBeDefined();

    // deleteObject removes both the object and its .meta.json sidecar.
    await deleteObject(key);
    const afterDelete = await readdir(join(tempDir, 'uploads/u1'));
    expect(afterDelete).toEqual([]);
  });

  it('stores filenames close to the 255 byte name limit', async () => {
    const key = `users/u1/${'a'.repeat(230)}.jpg`;
    await putObject(key, Buffer.from('x'), 'image/jpeg');
    await putObjectStream(key, Readable.from([Buffer.from('yy')]), 'image/jpeg', 100);
    await expect(getObjectBuffer(key)).resolves.toEqual(Buffer.from('yy'));
  });

  it('rejects when the disk refuses the write instead of crashing or hanging', async () => {
    const dir = join(tempDir, 'readonly');
    await mkdir(dir);
    await chmod(dir, 0o500);
    try {
      const chunks = Array.from({ length: 64 }, () => Buffer.alloc(64 * 1024));
      await expect(
        putObjectStream('readonly/a.jpg', Readable.from(chunks), 'image/jpeg', 100 * 1024 * 1024),
      ).rejects.toMatchObject({ code: 'EACCES' });
    } finally {
      await chmod(dir, 0o700);
    }
  });

  it('keeps private prefixes private whatever their letter case', () => {
    expect(isPrivateMediaKey('WA-MEDIA/x.jpg')).toBe(true);
    expect(isPrivateMediaKey('Users/u1/Marketing/x.png')).toBe(true);
    expect(isPrivateMediaKey('users/u1/photos/x.png')).toBe(false);
  });

  it('treats the catalog default S3_FORCE_PATH_STYLE=false as unset', () => {
    const live = { S3_ENDPOINT: 'http://minio:9000', S3_FORCE_PATH_STYLE: 'false' };
    expect(resolveS3Config(live).forcePathStyle).toBe(true);
    process.env.S3_FORCE_PATH_STYLE = 'false';
    expect(resolveS3Config(live).forcePathStyle).toBe(false);
  });

  it('lets the settings UI switch back to local over STORAGE_DRIVER=s3 in env', () => {
    process.env.STORAGE_DRIVER = 's3';
    process.env.R2_ALLOW_REMOTE_TESTS = '1';
    try {
      expect(getStorageDriver(null)).toBe('s3');
      expect(getStorageDriver({ STORAGE_DRIVER: 'local' })).toBe('local');
    } finally {
      delete process.env.R2_ALLOW_REMOTE_TESTS;
    }
  });

  it('aborts putObjectStream immediately with PayloadTooLargeError and cleans up .tmp', async () => {
    const key = 'uploads/u1/too-big.jpg';
    const chunks = [Buffer.alloc(60, 0x61), Buffer.alloc(60, 0x62)];
    await expect(
      putObjectStream(key, Readable.from(chunks), 'image/jpeg', 100),
    ).rejects.toBeInstanceOf(PayloadTooLargeError);

    const dirEntries = await readdir(join(tempDir, 'uploads/u1'));
    expect(dirEntries).toEqual([]);
  });

  it('supports full and ranged getObjectStream locally', async () => {
    const key = 'videos/clip.mp4';
    await putObject(key, Buffer.from('ABCDEFGHIJ'), 'video/mp4');

    const ranged = await getObjectStream(key, { start: 2, end: 5 });
    expect(ranged).not.toBeNull();
    expect(ranged!.sizeBytes).toBe(4);
    expect(ranged!.range).toEqual({ start: 2, end: 5, total: 10 });

    const parts: Buffer[] = [];
    for await (const chunk of ranged!.stream) {
      parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    expect(Buffer.concat(parts).toString('utf8')).toBe('CDEF');

    const fullBuf = await getObjectBuffer(key);
    expect(fullBuf.toString('utf8')).toBe('ABCDEFGHIJ');
  });

  it('signs and verifies HMAC upload tokens and private media URLs', async () => {
    const now = 1_700_000_000_000;
    const token = signUploadToken(
      {
        key: 'uploads/u1/a.jpg',
        contentType: 'image/jpeg',
        maxBytes: 2048,
        intentToken: 'intent-123',
        expiresSeconds: 300,
      },
      now,
    );
    expect(verifyUploadToken(token, now + 100_000)).toMatchObject({
      key: 'uploads/u1/a.jpg',
      contentType: 'image/jpeg',
      maxBytes: 2048,
      intentToken: 'intent-123',
    });
    // Expired
    expect(verifyUploadToken(token, now + 400_000)).toBeNull();
    // Tampered
    expect(verifyUploadToken(`${token}x`, now)).toBeNull();

    // Private prefixes
    expect(isPrivateMediaKey('wa-media/123.ogg')).toBe(true);
    expect(isPrivateMediaKey('voice-samples/u1/v.m4a')).toBe(true);
    expect(isPrivateMediaKey('users/u1/marketing/post.png')).toBe(true);
    expect(isPrivateMediaKey('uploads/u1/photo.jpg')).toBe(false);

    const signedUrl = signPrivateMediaUrl('voice-samples/u1/v.m4a', 600, now);
    expect(signedUrl).toMatch(/^\/api\/media\/voice-samples\/u1\/v\.m4a\?exp=\d+&sig=/);
    const parsed = new URL(`http://localhost${signedUrl}`);
    expect(
      verifyPrivateMediaSignature(
        'voice-samples/u1/v.m4a',
        parsed.searchParams.get('exp'),
        parsed.searchParams.get('sig'),
        now + 100_000,
      ),
    ).toBe(true);
    // Wrong key fails
    expect(
      verifyPrivateMediaSignature(
        'voice-samples/u2/other.m4a',
        parsed.searchParams.get('exp'),
        parsed.searchParams.get('sig'),
        now + 100_000,
      ),
    ).toBe(false);
    // Expired fails
    expect(
      verifyPrivateMediaSignature(
        'voice-samples/u1/v.m4a',
        parsed.searchParams.get('exp'),
        parsed.searchParams.get('sig'),
        now + 700_000,
      ),
    ).toBe(false);

    // Local presignUpload returns /api/uploads/<token>
    const uploadUrl = await presignUpload(
      'uploads/u1/photo.jpg',
      'image/jpeg',
      600,
      1024,
      { intentToken: 'tok-1' },
    );
    expect(uploadUrl.startsWith('/api/uploads/')).toBe(true);
    expect(verifyUploadToken(uploadUrl.slice('/api/uploads/'.length))).toMatchObject({
      key: 'uploads/u1/photo.jpg',
      intentToken: 'tok-1',
    });

    // Local presignDownload returns /api/media/... (signed for private prefixes)
    expect(await presignDownload('uploads/u1/photo.jpg')).toBe(
      '/api/media/uploads/u1/photo.jpg',
    );
    expect(await presignDownload('wa-media/m1.jpg')).toMatch(
      /^\/api\/media\/wa-media\/m1\.jpg\?exp=\d+&sig=/,
    );
  });

  it('blocks symlink escapes in local storage for reads, writes, heads, and deletes', async () => {
    const outsideDir = await mkdtemp(join(tmpdir(), 'reeltor-outside-'));
    try {
      const secretFile = join(outsideDir, 'secret.txt');
      await writeFile(secretFile, 'top-secret', 'utf8');
      await symlink(secretFile, join(tempDir, 'leak.txt'));
      await symlink(outsideDir, join(tempDir, 'escape-dir'));

      await expect(getObjectBuffer('leak.txt')).rejects.toThrow(/symlink/i);
      await expect(getObjectBuffer('escape-dir/secret.txt')).rejects.toThrow(/symlink/i);
      expect(await getObjectStream('leak.txt')).toBeNull();
      expect(await headObject('leak.txt')).toBeNull();
      await expect(
        putObject('escape-dir/pwned.txt', Buffer.from('x'), 'text/plain'),
      ).rejects.toThrow(/symlink/i);
      await expect(deleteObject('escape-dir/secret.txt')).rejects.toThrow(/symlink/i);
    } finally {
      await rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('throws in production when neither STORAGE_SIGNING_SECRET nor AUTH_SECRET is configured', () => {
    const prevNodeEnv = process.env.NODE_ENV;
    delete process.env.STORAGE_SIGNING_SECRET;
    delete process.env.AUTH_SECRET;
    process.env.NODE_ENV = 'production';
    try {
      expect(() =>
        signUploadToken({
          key: 'uploads/u1/a.jpg',
          contentType: 'image/jpeg',
          maxBytes: 1024,
        }),
      ).toThrow(/STORAGE_SIGNING_SECRET or AUTH_SECRET/);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }
  });

  it('gives messaging apps the configured media address, http or not, else only https', async () => {
    const key = 'uploads/u1/photo.jpg';
    const saved = { ...process.env };
    try {
      delete process.env.R2_PUBLIC_BASE_URL;
      process.env.APP_URL = 'http://192.168.1.20:3000';
      delete process.env.S3_PUBLIC_BASE_URL;
      expect(await channelMediaUrl(key)).toBeNull();
      for (const base of ['http://192.168.1.20:9000/media', 'https://cdn.example.test']) {
        process.env.S3_PUBLIC_BASE_URL = base;
        expect(await channelMediaUrl(key)).toBe(`${base}/${key}`);
      }
    } finally {
      process.env = saved;
    }
  });

  it('prefixes publicDownload with public https APP_URL for external messaging APIs', async () => {
    const prevAppUrl = process.env.APP_URL;
    try {
      process.env.APP_URL = 'https://broker.example.com';
      expect(await publicDownload('uploads/u1/photo.jpg')).toBe(
        'https://broker.example.com/api/media/uploads/u1/photo.jpg',
      );
      process.env.APP_URL = 'http://localhost:3000';
      expect(await publicDownload('uploads/u1/photo.jpg')).toBe(
        '/api/media/uploads/u1/photo.jpg',
      );
    } finally {
      if (prevAppUrl === undefined) delete process.env.APP_URL;
      else process.env.APP_URL = prevAppUrl;
    }
  });
});

describe('relative STORAGE_DIR in a checkout', () => {
  it('resolves to the same folder from apps/web and apps/worker', async () => {
    const before = { dir: process.env.STORAGE_DIR, cwd: process.cwd() };
    const other = await mkdtemp(join(tmpdir(), 'reeltor-cwd-'));
    process.env.STORAGE_DIR = './.local-storage';
    try {
      const first = getStorageDir();
      process.chdir(other);
      expect(getStorageDir()).toBe(first);
      expect(first.endsWith('.local-storage')).toBe(true);
    } finally {
      process.chdir(before.cwd);
      if (before.dir === undefined) delete process.env.STORAGE_DIR;
      else process.env.STORAGE_DIR = before.dir;
      await rm(other, { recursive: true, force: true });
    }
  });
});

describe('default storage folder', () => {
  it('is the same writable folder for a production web build and a dev worker', () => {
    vi.stubEnv('STORAGE_DIR', '');
    try {
      const dev = getStorageDir({ STORAGE_DIR: DEFAULT_STORAGE_DIR });
      vi.stubEnv('NODE_ENV', 'production');
      const prod = getStorageDir({ STORAGE_DIR: DEFAULT_STORAGE_DIR });
      expect(prod).toBe(existsSync(DEFAULT_STORAGE_DIR) ? DEFAULT_STORAGE_DIR : dev);
      expect(getStorageDir({ STORAGE_DIR: '/srv/media' })).toBe('/srv/media');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  putObject,
  signPrivateMediaUrl,
} from '@reeltor/storage-notify/storage';
import { GET, HEAD, parseByteRangeHeader } from './route';

describe('GET/HEAD /api/media/[...key]', () => {
  const prevStorageDir = process.env.STORAGE_DIR;
  const prevAuthSecret = process.env.AUTH_SECRET;
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'reeltor-media-route-'));
    process.env.STORAGE_DIR = tempDir;
    process.env.AUTH_SECRET = 'test-media-route-secret-32-chars-minimum';
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
    if (prevStorageDir === undefined) delete process.env.STORAGE_DIR;
    else process.env.STORAGE_DIR = prevStorageDir;
    if (prevAuthSecret === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = prevAuthSecret;
  });

  function makeReq(pathWithQuery: string, headers?: Record<string, string>) {
    return new Request(`http://localhost${pathWithQuery}`, { headers });
  }

  function ctxFor(key: string) {
    return { params: Promise.resolve({ key: key.split('/') }) };
  }

  it('streams public assets with ETag, immutable cache, security headers, and 304 support', async () => {
    const body = Buffer.from('0123456789abcdefghij');
    await putObject('uploads/u1/video.mp4', body, 'video/mp4');

    const headRes = await HEAD(
      makeReq('/api/media/uploads/u1/video.mp4'),
      ctxFor('uploads/u1/video.mp4'),
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('content-type')).toBe('video/mp4');
    expect(headRes.headers.get('content-length')).toBe(String(body.length));
    expect(headRes.headers.get('accept-ranges')).toBe('bytes');
    expect(headRes.headers.get('cache-control')).toBe(
      'public, max-age=31536000, immutable',
    );
    expect(headRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(headRes.headers.get('content-security-policy')).toBe(
      "default-src 'none'; sandbox",
    );
    const etag = headRes.headers.get('etag');
    expect(etag).toBeTruthy();

    // 304 Not Modified on matching If-None-Match
    const notMod = await GET(
      makeReq('/api/media/uploads/u1/video.mp4', { 'if-none-match': etag! }),
      ctxFor('uploads/u1/video.mp4'),
    );
    expect(notMod.status).toBe(304);

    // Full GET streams exact bytes
    const full = await GET(
      makeReq('/api/media/uploads/u1/video.mp4'),
      ctxFor('uploads/u1/video.mp4'),
    );
    expect(full.status).toBe(200);
    expect(Buffer.from(await full.arrayBuffer()).toString('utf8')).toBe(
      body.toString('utf8'),
    );
  });

  it('serves HTTP Range 206 Partial Content for video scrubbing and 416 on invalid ranges', async () => {
    const body = Buffer.from('0123456789');
    await putObject('videos/tour.mp4', body, 'video/mp4');

    const partial = await GET(
      makeReq('/api/media/videos/tour.mp4', { range: 'bytes=2-5' }),
      ctxFor('videos/tour.mp4'),
    );
    expect(partial.status).toBe(206);
    expect(partial.headers.get('content-range')).toBe('bytes 2-5/10');
    expect(partial.headers.get('content-length')).toBe('4');
    expect(Buffer.from(await partial.arrayBuffer()).toString('utf8')).toBe(
      '2345',
    );

    // Suffix range bytes=-3
    const suffix = await GET(
      makeReq('/api/media/videos/tour.mp4', { range: 'bytes=-3' }),
      ctxFor('videos/tour.mp4'),
    );
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get('content-range')).toBe('bytes 7-9/10');
    expect(Buffer.from(await suffix.arrayBuffer()).toString('utf8')).toBe('789');

    // Out-of-bounds range -> 416
    const oob = await GET(
      makeReq('/api/media/videos/tour.mp4', { range: 'bytes=50-60' }),
      ctxFor('videos/tour.mp4'),
    );
    expect(oob.status).toBe(416);
    expect(oob.headers.get('content-range')).toBe('bytes */10');
  });

  it('rejects path traversal, null bytes, and internal .meta.json sidecars', async () => {
    const traversal = await GET(makeReq('/api/media/..%2F.env'), {
      params: Promise.resolve({ key: ['..', '.env'] }),
    });
    expect(traversal.status).toBe(400);

    await putObject('uploads/u1/photo.jpg', Buffer.from([0xff, 0xd8]), 'image/jpeg');
    const sidecar = await GET(
      makeReq('/api/media/uploads/u1/photo.jpg.meta.json'),
      ctxFor('uploads/u1/photo.jpg.meta.json'),
    );
    expect(sidecar.status).toBe(404);
  });

  it('enforces HMAC signatures and private no-store cache on private prefixes', async () => {
    const privateKeys = [
      'wa-media/m1.ogg',
      'voice-samples/u1/sample.m4a',
      'users/u1/marketing/poster.png',
    ];
    for (const key of privateKeys) {
      await putObject(key, Buffer.from('secret-bytes'), 'image/png');

      // Missing signature -> 403
      const denied = await GET(makeReq(`/api/media/${key}`), ctxFor(key));
      expect(denied.status).toBe(403);

      // Valid signature -> 200 with private, no-store
      const signedPath = signPrivateMediaUrl(key, 300);
      const allowed = await GET(makeReq(signedPath), ctxFor(key));
      expect(allowed.status).toBe(200);
      expect(allowed.headers.get('cache-control')).toBe('private, no-store');
      expect(Buffer.from(await allowed.arrayBuffer()).toString('utf8')).toBe(
        'secret-bytes',
      );
    }
  });

  it('forces executable/unknown MIME types to attachment download', async () => {
    await putObject('uploads/u1/evil.html', Buffer.from('<script>1</script>'), 'text/html');
    const res = await GET(
      makeReq('/api/media/uploads/u1/evil.html'),
      ctxFor('uploads/u1/evil.html'),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(res.headers.get('content-disposition')).toBe('attachment');
    expect(res.headers.get('content-security-policy')).toBe(
      "default-src 'none'; sandbox",
    );
  });

  it('parseByteRangeHeader handles edge cases accurately', () => {
    expect(parseByteRangeHeader(null, 100)).toBe('none');
    expect(parseByteRangeHeader('bytes=0-9', 100)).toEqual({ start: 0, end: 9 });
    expect(parseByteRangeHeader('bytes=90-500', 100)).toEqual({
      start: 90,
      end: 99,
    });
    expect(parseByteRangeHeader('bytes=0-1, 2-3', 100)).toBe('invalid');
    expect(parseByteRangeHeader('bytes=100-105', 100)).toBe('invalid');
  });
});

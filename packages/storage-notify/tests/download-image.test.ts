import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DOWNLOAD_MAX_BYTES,
  DownloadImageError,
  assertPublicHttpUrl,
  detectImageMagic,
  downloadImage,
  isPrivateIp,
} from '../src/download-image';

// Minimal valid-enough magic headers (not full images — magic check only).
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9, 0x00, 0x01, 0x02, 0x03]);
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00,
]);
const WEBP = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.from([0x08, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP'),
  Buffer.from([0x00, 0x00]),
]);

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

function startServer(handler: Handler): Promise<{
  base: string;
  close: () => Promise<void>;
}> {
  const server = createServer(handler);
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({
        base: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise((res, rej) =>
            server.close((err) => (err ? rej(err) : res())),
          ),
      });
    });
    server.on('error', reject);
  });
}

/** Allow the local fixture server (SSRF would otherwise block 127.0.0.1). */
async function allowLocal(url: string): Promise<void> {
  const u = new URL(url);
  if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') return;
  await assertPublicHttpUrl(url, async () => ['8.8.8.8']);
}

describe('detectImageMagic / isPrivateIp', () => {
  it('detects jpeg/png/webp and rejects garbage', () => {
    expect(detectImageMagic(JPEG)).toBe('image/jpeg');
    expect(detectImageMagic(PNG)).toBe('image/png');
    expect(detectImageMagic(WEBP)).toBe('image/webp');
    expect(detectImageMagic(Buffer.from('not-an-image'))).toBeNull();
  });

  it('classifies private/loopback/link-local IPs', () => {
    expect(isPrivateIp('127.0.0.1')).toBe(true);
    expect(isPrivateIp('10.0.0.1')).toBe(true);
    expect(isPrivateIp('192.168.1.1')).toBe(true);
    expect(isPrivateIp('169.254.169.254')).toBe(true);
    expect(isPrivateIp('8.8.8.8')).toBe(false);
    expect(isPrivateIp('::1')).toBe(true);
  });

  it.each([
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::7f00:1',
    '64:ff9b::a9fe:a9fe',
    '2002:7f00:1::',
    'fe90::1',
    'fd00::1',
    'ff02::1',
    '224.0.0.1',
  ])('refuses the private address form %s', (ip) => {
    expect(isPrivateIp(ip)).toBe(true);
  });

  it.each(['2606:4700:4700::1111', '::ffff:8.8.8.8', '2001:4860:4860:0:0:0:0:8888'])(
    'allows the public address %s',
    (ip) => {
      expect(isPrivateIp(ip)).toBe(false);
    },
  );

  it('blocks an IPv4-mapped loopback URL literal', async () => {
    await expect(assertPublicHttpUrl('http://[::ffff:127.0.0.1]/x')).rejects.toMatchObject({
      code: 'ssrf',
    });
  });
});

describe('downloadImage — streaming bounds', () => {
  let base = '';
  let close: () => Promise<void> = async () => {};

  beforeAll(async () => {
    const s = await startServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      const path = url.pathname;

      if (path === '/jpg-alias.jpg') {
        res.writeHead(200, { 'content-type': 'image/jpg' });
        res.end(JPEG);
        return;
      }
      if (path === '/ok.jpg') {
        res.writeHead(200, {
          'content-type': 'image/jpeg',
          'content-length': String(JPEG.length),
        });
        res.end(JPEG);
        return;
      }
      if (path === '/ok.png') {
        res.writeHead(200, { 'content-type': 'image/png' });
        res.end(PNG);
        return;
      }
      if (path === '/ok.webp') {
        res.writeHead(200, { 'content-type': 'image/webp' });
        res.end(WEBP);
        return;
      }
      if (path === '/oversized-cl') {
        res.writeHead(200, {
          'content-type': 'image/jpeg',
          'content-length': String(DOWNLOAD_MAX_BYTES + 1),
        });
        // Body is never fully sent — Content-Length alone must reject.
        res.end(JPEG);
        return;
      }
      if (path === '/chunked-huge') {
        res.writeHead(200, { 'content-type': 'image/jpeg' });
        // Stream well past the cap without Content-Length.
        const chunk = Buffer.alloc(1024 * 256, 0xff);
        // Prefix with JPEG magic so we pass initial reads.
        res.write(JPEG);
        let sent = JPEG.length;
        const pump = () => {
          while (sent < DOWNLOAD_MAX_BYTES + chunk.length) {
            const ok = res.write(chunk);
            sent += chunk.length;
            if (!ok) {
              res.once('drain', pump);
              return;
            }
          }
          res.end();
        };
        pump();
        return;
      }
      if (path === '/slow') {
        // Never ends — client timeout must fire.
        res.writeHead(200, { 'content-type': 'image/jpeg' });
        res.write(JPEG.subarray(0, 3));
        return;
      }
      if (path === '/redir-private') {
        res.writeHead(302, { location: 'http://127.0.0.1:9/secret' });
        res.end();
        return;
      }
      if (path === '/redir-ok') {
        res.writeHead(302, { location: '/ok.jpg' });
        res.end();
        return;
      }
      if (path === '/bad-magic') {
        res.writeHead(200, { 'content-type': 'image/jpeg' });
        res.end(Buffer.from('<html>not an image</html>'));
        return;
      }
      if (path === '/mismatch') {
        // Magic is PNG but Content-Type claims JPEG.
        res.writeHead(200, { 'content-type': 'image/jpeg' });
        res.end(PNG);
        return;
      }
      if (path === '/too-many') {
        res.writeHead(302, { location: '/too-many-2' });
        res.end();
        return;
      }
      if (path === '/too-many-2') {
        res.writeHead(302, { location: '/too-many-3' });
        res.end();
        return;
      }
      if (path === '/too-many-3') {
        res.writeHead(302, { location: '/too-many-4' });
        res.end();
        return;
      }
      if (path === '/too-many-4') {
        res.writeHead(302, { location: '/ok.jpg' });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end('nope');
    });
    base = s.base;
    close = s.close;
  });

  afterAll(async () => {
    await close();
  });

  it('accepts the common image/jpg content type for a real JPEG', async () => {
    await expect(
      downloadImage(`${base}/jpg-alias.jpg`, { assertSafeUrl: allowLocal }),
    ).resolves.toMatchObject({ contentType: 'image/jpeg' });
  });

  it('downloads valid JPEG/PNG/WebP', async () => {
    const jpg = await downloadImage(`${base}/ok.jpg`, {
      assertSafeUrl: allowLocal,
    });
    expect(jpg.contentType).toBe('image/jpeg');
    expect(jpg.bytesRead).toBe(JPEG.length);

    const png = await downloadImage(`${base}/ok.png`, {
      assertSafeUrl: allowLocal,
    });
    expect(png.contentType).toBe('image/png');

    const webp = await downloadImage(`${base}/ok.webp`, {
      assertSafeUrl: allowLocal,
    });
    expect(webp.contentType).toBe('image/webp');
  });

  it('rejects oversized Content-Length before reading the body', async () => {
    await expect(
      downloadImage(`${base}/oversized-cl`, { assertSafeUrl: allowLocal }),
    ).rejects.toMatchObject({ code: 'too_large' });
  });

  it('aborts a chunked body that exceeds the byte cap', async () => {
    await expect(
      downloadImage(`${base}/chunked-huge`, {
        assertSafeUrl: allowLocal,
        maxBytes: 64 * 1024, // small cap so the test is fast
      }),
    ).rejects.toMatchObject({ code: 'too_large' });
  });

  it('times out a slow body', async () => {
    await expect(
      downloadImage(`${base}/slow`, {
        assertSafeUrl: allowLocal,
        timeoutMs: 100,
      }),
    ).rejects.toMatchObject({ code: 'timeout' });
  });

  it('blocks a redirect to a private IP (SSRF)', async () => {
    // Default SSRF (no allowLocal) so 127.0.0.1 redirect is blocked.
    // First hop must be allowed to reach the redirect response.
    await expect(
      downloadImage(`${base}/redir-private`, {
        assertSafeUrl: async (u) => {
          if (u.startsWith(base)) return;
          await assertPublicHttpUrl(u, async () => ['127.0.0.1']);
        },
      }),
    ).rejects.toMatchObject({ code: 'ssrf' });
  });

  it('follows a safe redirect within the hop budget', async () => {
    const r = await downloadImage(`${base}/redir-ok`, {
      assertSafeUrl: allowLocal,
    });
    expect(r.contentType).toBe('image/jpeg');
  });

  it('rejects invalid magic bytes', async () => {
    await expect(
      downloadImage(`${base}/bad-magic`, { assertSafeUrl: allowLocal }),
    ).rejects.toMatchObject({ code: 'bad_magic' });
  });

  it('rejects Content-Type / magic mismatch', async () => {
    await expect(
      downloadImage(`${base}/mismatch`, { assertSafeUrl: allowLocal }),
    ).rejects.toMatchObject({ code: 'content_mismatch' });
  });

  it('rejects more than three redirects', async () => {
    await expect(
      downloadImage(`${base}/too-many`, { assertSafeUrl: allowLocal }),
    ).rejects.toMatchObject({ code: 'too_many_redirects' });
  });

  it('assertPublicHttpUrl rejects literal private hosts', async () => {
    await expect(assertPublicHttpUrl('http://127.0.0.1/x')).rejects.toBeInstanceOf(
      DownloadImageError,
    );
    await expect(
      assertPublicHttpUrl('http://169.254.169.254/latest'),
    ).rejects.toMatchObject({ code: 'ssrf' });
  });
});

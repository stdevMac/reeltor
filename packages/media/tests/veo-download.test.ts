import { describe, it, expect, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { downloadVideoContent } from '../src/veo';

// OpenRouter's content URL (`/videos/{id}/content`) 302-redirects to object
// storage. undici's `request` no longer accepts the `maxRedirections` option
// (it throws "maxRedirections is not supported, use the redirect interceptor"),
// which silently broke video downloads in the worker. downloadVideoContent
// must follow the redirect via the interceptor and return the final bytes.
describe('downloadVideoContent', () => {
  const servers: Server[] = [];
  afterAll(() => servers.forEach((s) => s.close()));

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

  it('follows a 302 redirect and returns the final body bytes', async () => {
    const PAYLOAD = Buffer.from('fake-mp4-bytes');
    const base = await listen((req, res) => {
      if (req.url?.startsWith('/content')) {
        res.writeHead(302, { Location: `${base}/file.mp4` });
        res.end();
        return;
      }
      if (req.url === '/file.mp4') {
        res.writeHead(200, { 'Content-Type': 'video/mp4' });
        res.end(PAYLOAD);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const buf = await downloadVideoContent(`${base}/content?index=0`);
    expect(Buffer.compare(buf, PAYLOAD)).toBe(0);
  });

  it('throws with the status code on a non-200 (no redirect)', async () => {
    const base = await listen((_req, res) => {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('forbidden');
    });
    await expect(downloadVideoContent(`${base}/x`)).rejects.toThrow(/403/);
  });
});

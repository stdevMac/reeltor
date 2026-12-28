import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

let status = 200;
let server: Server;

beforeAll(async () => {
  server = createServer((_req, res) => {
    res.writeHead(status, { 'content-length': '1' }).end();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  vi.stubEnv('STORAGE_DRIVER', 's3');
  vi.stubEnv('R2_ALLOW_REMOTE_TESTS', '1');
  vi.stubEnv('S3_ENDPOINT', `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  vi.stubEnv('S3_FORCE_PATH_STYLE', 'true');
  vi.stubEnv('S3_ACCESS_KEY_ID', 'test');
  vi.stubEnv('S3_SECRET_ACCESS_KEY', 'test');
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await new Promise((done) => server.close(done));
});

it.each([
  [200, false],
  [404, true],
  [403, false],
  [503, false],
])('with storage answering %d, the object counts as missing: %s', async (answer, missing) => {
  const { isObjectMissing } = await import('../src/storage');
  status = answer;
  expect(await isObjectMissing('imports/user/a.webp')).toBe(missing);
});

it('knows a missing local file from a present one', async () => {
  vi.stubEnv('STORAGE_DRIVER', 'local');
  const { deleteObject, isObjectMissing, putObject } = await import('../src/storage');
  const key = `imports/missing-test/${crypto.randomUUID()}.webp`;
  expect(await isObjectMissing(key)).toBe(true);
  await putObject(key, Buffer.from('x'), 'image/webp');
  expect(await isObjectMissing(key)).toBe(false);
  await deleteObject(key);
});

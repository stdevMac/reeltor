import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getObjectBuffer,
  headObject,
  objectExists,
  signUploadToken,
} from '@reeltor/storage-notify/storage';

let mockIntentRow: {
  id: string;
  status: string;
  expectedContentType: string;
  expectedBytes: number;
  expiresAt: Date;
} | null = null;

vi.mock('@reeltor/db', () => ({
  workspaceUploadIntents: {
    id: 'id',
    status: 'status',
    expectedContentType: 'expected_content_type',
    expectedBytes: 'expected_bytes',
    expiresAt: 'expires_at',
    objectKey: 'object_key',
    intentToken: 'intent_token',
  },
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => (mockIntentRow ? [mockIntentRow] : []),
        }),
      }),
    }),
  },
}));

import { PUT } from './route';

describe('PUT /api/uploads/[token]', () => {
  const prevStorageDir = process.env.STORAGE_DIR;
  const prevAuthSecret = process.env.AUTH_SECRET;
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'reeltor-upload-proxy-'));
    process.env.STORAGE_DIR = tempDir;
    process.env.AUTH_SECRET = 'test-upload-proxy-secret-32-chars-minimum';
    mockIntentRow = {
      id: 'intent-row-1',
      status: 'issued',
      expectedContentType: 'image/jpeg',
      expectedBytes: 128,
      expiresAt: new Date(Date.now() + 600_000),
    };
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
    if (prevStorageDir === undefined) delete process.env.STORAGE_DIR;
    else process.env.STORAGE_DIR = prevStorageDir;
    if (prevAuthSecret === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = prevAuthSecret;
  });

  function makePut(
    token: string,
    body: Buffer | ReadableStream<Uint8Array>,
    headers: Record<string, string>,
  ) {
    return PUT(
      new Request(`http://localhost/api/uploads/${token}`, {
        method: 'PUT',
        headers,
        body: body as BodyInit,
        // @ts-expect-error — Node undici duplex option for streaming bodies
        duplex: 'half',
      }),
      { params: Promise.resolve({ token }) },
    );
  }

  it('writes atomically with sidecar metadata for a valid token and active intent', async () => {
    const key = 'uploads/u1/photo.jpg';
    const token = signUploadToken({
      key,
      contentType: 'image/jpeg',
      maxBytes: 128,
      intentToken: crypto.randomUUID(),
    });
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

    const res = await makePut(token, bytes, {
      'content-type': 'image/jpeg',
      'content-length': String(bytes.length),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { ok: boolean; key: string; sizeBytes: number; sha256: string };
    expect(json).toMatchObject({ ok: true, key, sizeBytes: bytes.length });
    expect(res.headers.get('etag')).toBe(`"${json.sha256}"`);

    const stored = await getObjectBuffer(key);
    expect(stored.equals(bytes)).toBe(true);
    const meta = await headObject(key);
    expect(meta).toMatchObject({
      sizeBytes: bytes.length,
      contentType: 'image/jpeg',
      checksum: json.sha256,
    });
  });

  it('rejects invalid or expired HMAC tokens with 401', async () => {
    const res = await makePut('bad.token', Buffer.from('x'), {
      'content-type': 'image/jpeg',
    });
    expect(res.status).toBe(401);
  });

  it('rejects missing, consumed, or expired workspace_upload_intents with 403', async () => {
    const key = 'uploads/u1/photo.jpg';
    const token = signUploadToken({
      key,
      contentType: 'image/jpeg',
      maxBytes: 128,
    });

    mockIntentRow = null;
    expect(
      (await makePut(token, Buffer.from('abc'), { 'content-type': 'image/jpeg' })).status,
    ).toBe(403);

    mockIntentRow = {
      id: 'i1',
      status: 'consumed',
      expectedContentType: 'image/jpeg',
      expectedBytes: 128,
      expiresAt: new Date(Date.now() + 600_000),
    };
    expect(
      (await makePut(token, Buffer.from('abc'), { 'content-type': 'image/jpeg' })).status,
    ).toBe(403);
  });

  it('rejects disallowed or mismatched Content-Type with 415', async () => {
    const key = 'uploads/u1/photo.jpg';
    const token = signUploadToken({
      key,
      contentType: 'image/jpeg',
      maxBytes: 128,
    });
    const res = await makePut(token, Buffer.from('<html/>'), {
      'content-type': 'text/html',
    });
    expect(res.status).toBe(415);
    expect(await objectExists(key)).toBe(false);
  });

  it('aborts with 413 Payload Too Large when streamed body exceeds cap', async () => {
    const key = 'uploads/u1/oversized.jpg';
    const token = signUploadToken({
      key,
      contentType: 'image/jpeg',
      maxBytes: 32,
    });
    mockIntentRow!.expectedBytes = 32;

    // Stream without Content-Length header so the streaming byte-cap guard triggers.
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(20));
        controller.enqueue(new Uint8Array(20));
        controller.close();
      },
    });
    const res = await makePut(token, stream, { 'content-type': 'image/jpeg' });
    expect(res.status).toBe(413);
    expect(await objectExists(key)).toBe(false);
  });
});

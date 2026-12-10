import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  getObjectBuffer,
  getObjectSize,
  headObject,
  isSafeR2Key,
  putObject,
} from './r2';

describe('R2 key safety', () => {
  it('rejects traversal-shaped keys before the local fallback resolves paths', async () => {
    expect(isSafeR2Key('users/u/marketing/post.png')).toBe(true);
    expect(isSafeR2Key('users/u/marketing/../../apps/web/.env')).toBe(false);
    expect(isSafeR2Key('users\\u\\marketing\\post.png')).toBe(false);

    await expect(
      getObjectBuffer('users/u/marketing/../../apps/web/.env'),
    ).rejects.toThrow('Unsafe R2 key');
  });

  it('returns local fallback object size without reading the object body', async () => {
    const key = `tests/${Date.now()}-${Math.random().toString(36).slice(2)}.txt`;
    await putObject(key, Buffer.from('hello'), 'text/plain');
    await expect(getObjectSize(key)).resolves.toBe(5);
  });

  it('headObject returns size, content type, checksum, and lastModified locally', async () => {
    const body = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const key = `tests/${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`;
    await putObject(key, body, 'image/jpeg');
    const meta = await headObject(key);
    expect(meta).not.toBeNull();
    expect(meta!.sizeBytes).toBe(body.length);
    expect(meta!.contentType).toBe('image/jpeg');
    expect(meta!.checksum).toBe(
      createHash('sha256').update(body).digest('hex'),
    );
    expect(meta!.lastModified).toBeInstanceOf(Date);
    await expect(headObject('tests/does-not-exist-xyz.jpg')).resolves.toBeNull();
  });
});

import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  class TestUnauthenticatedError extends Error {}
  return {
    UnauthenticatedError: TestUnauthenticatedError,
    ensureUser: vi.fn(async () => ({ id: 'user-a', email: 'a@test.local' })),
    getObjectBuffer: vi.fn(async () => Buffer.from('png')),
  };
});

vi.mock('@/lib/ensure-user', () => ({
  UnauthenticatedError: mocks.UnauthenticatedError,
  ensureUser: mocks.ensureUser,
}));

vi.mock('@reeltor/storage-notify/r2', () => ({
  getObjectBuffer: mocks.getObjectBuffer,
  isSafeR2Key: (key: string) =>
    Boolean(key && !key.includes('..') && !key.includes('\\')),
}));

import { GET } from './route';

function requestFor(key: string): NextRequest {
  return new NextRequest(
    `http://localhost/api/marketing/asset?key=${encodeURIComponent(key)}`,
  );
}

beforeEach(() => {
  mocks.ensureUser.mockReset();
  mocks.ensureUser.mockResolvedValue({ id: 'user-a', email: 'a@test.local' });
  mocks.getObjectBuffer.mockReset();
  mocks.getObjectBuffer.mockResolvedValue(Buffer.from('png'));
});

describe('/api/marketing/asset', () => {
  it('returns 401 when unauthenticated', async () => {
    mocks.ensureUser.mockRejectedValueOnce(
      new mocks.UnauthenticatedError('login required'),
    );

    const res = await GET(
      requestFor('users/user-a/marketing/post/just_listed.1x1.png'),
    );

    expect(res.status).toBe(401);
    expect(mocks.getObjectBuffer).not.toHaveBeenCalled();
  });

  it('returns 403 for another user key', async () => {
    const res = await GET(
      requestFor('users/user-b/marketing/post/just_listed.1x1.png'),
    );

    expect(res.status).toBe(403);
    expect(mocks.getObjectBuffer).not.toHaveBeenCalled();
  });

  it('returns 403 for traversal-shaped owner keys before storage lookup', async () => {
    const res = await GET(
      requestFor('users/user-a/marketing/../../apps/web/.env'),
    );

    expect(res.status).toBe(403);
    expect(mocks.getObjectBuffer).not.toHaveBeenCalled();
  });

  it('returns 403 for backslash keys before storage lookup', async () => {
    const res = await GET(
      requestFor('users/user-a/marketing\\post\\just_listed.png'),
    );

    expect(res.status).toBe(403);
    expect(mocks.getObjectBuffer).not.toHaveBeenCalled();
  });

  it('returns 404 when owner key is missing', async () => {
    mocks.getObjectBuffer.mockRejectedValueOnce(
      Object.assign(new Error('missing object'), { code: 'NoSuchKey' }),
    );

    const res = await GET(
      requestFor('users/user-a/marketing/post/missing.png'),
    );

    expect(res.status).toBe(404);
  });

  it('returns image/png for owner key', async () => {
    const res = await GET(
      requestFor('users/user-a/marketing/post/just_listed.1x1.png'),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('image/png');
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe('png');
  });
});

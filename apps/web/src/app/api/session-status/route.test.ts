import { describe, expect, it, vi } from 'vitest';

const authMock = vi.hoisted(() => vi.fn());

vi.mock('@/auth', () => ({ auth: authMock }));

import { GET } from './route';

describe('GET /api/session-status', () => {
  it('returns signedIn=false for anonymous visitors without an error status', async () => {
    authMock.mockResolvedValueOnce(null);

    const res = await GET();

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ signedIn: false });
  });

  it('returns signedIn=true and the user id when the session has one', async () => {
    authMock.mockResolvedValueOnce({ user: { id: 'user_123' } });

    const res = await GET();

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ signedIn: true, userId: 'user_123' });
  });

  it('fails closed to anonymous if auth throws', async () => {
    authMock.mockRejectedValueOnce(new Error('auth unavailable'));

    const res = await GET();

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ signedIn: false });
  });
});

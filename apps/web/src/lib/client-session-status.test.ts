import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchSessionUserId,
  fetchSignedInStatus,
} from './client-session-status';

describe('client session-status probes', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('fetchSignedInStatus is true when signedIn is true', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ signedIn: true, userId: 'user_123' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
    await expect(fetchSignedInStatus()).resolves.toBe(true);
  });

  it('fetchSessionUserId returns the id only when signed in', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ signedIn: true, userId: 'user_123' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchSessionUserId()).resolves.toBe('user_123');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/session-status',
      expect.objectContaining({
        credentials: 'same-origin',
        cache: 'no-store',
      }),
    );
  });

  it('fetchSessionUserId is null for anonymous payloads', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ signedIn: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
    await expect(fetchSessionUserId()).resolves.toBeNull();
  });

  it('fails closed when the probe errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline');
      }),
    );
    await expect(fetchSignedInStatus()).resolves.toBe(false);
    await expect(fetchSessionUserId()).resolves.toBeNull();
  });
});

/**
 * MEDIUM #8 (SSRF): the videos route is upload-only. A legacy `inputType:'url'`
 * body is now rejected by the schema (z.literal('upload')) before any work.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => ({ id: 'u1', email: 'x@test.local' }),
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async () => ({ allowed: true, retryAfter: 0 }),
}));
vi.mock('@/lib/org-context', () => ({
  assertNotViewer: vi.fn(async () => ({
    user: { id: 'u1', email: 'x@test.local' },
    org: null,
  })),
  ViewerReadOnlyError: class ViewerReadOnlyError extends Error {},
}));

import { POST } from '../src/app/api/videos/route';

function postBody(body: unknown): Request {
  return new Request('http://localhost/api/videos', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/videos (upload-only)', () => {
  it('rejects an inputType:url body with 400 (schema no longer allows url)', async () => {
    const res = await POST(
      postBody({
        inputType: 'url',
        sourceUrl: 'http://169.254.169.254/latest/meta-data/',
      }),
    );
    expect(res.status).toBe(400);
  });

  it('rejects an upload body with no sourcePhotos (400 sourcePhotos required)', async () => {
    const res = await POST(postBody({ inputType: 'upload' }));
    expect(res.status).toBe(400);
    expect((await res.json()) as { error: string }).toEqual({
      error: 'sourcePhotos required',
    });
  });

  // T1 (HIGH IDOR): sourcePhotos keys must live in the caller's own upload
  // namespace. A foreign-namespaced key (or any non-own-upload shape) must be
  // rejected with 400 invalid_key BEFORE any subscription/balance/DB work, so
  // a foreign tenant's private object can never be baked into the attacker's
  // public /v video. Mirrors the listings/[id]/photos guard.
  it('rejects sourcePhotos containing a foreign-namespaced key (400 invalid_key)', async () => {
    const res = await POST(
      postBody({
        inputType: 'upload',
        // Belongs to user u2, not the mocked caller u1.
        sourcePhotos: ['uploads/u2/abc-def-photo.jpg'],
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()) as { error: string }).toEqual({
      error: 'invalid_key',
    });
  });

  it('rejects sourcePhotos with a non-upload-shaped key (400 invalid_key)', async () => {
    const res = await POST(
      postBody({
        inputType: 'upload',
        sourcePhotos: ['photos/random.jpg'],
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()) as { error: string }).toEqual({
      error: 'invalid_key',
    });
  });
});

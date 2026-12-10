import { beforeEach, describe, expect, it, vi } from 'vitest';

const ensureUserMock = vi.hoisted(() => vi.fn());
const assertNotViewerMock = vi.hoisted(() => vi.fn());
const firstTouchMock = vi.hoisted(() => vi.fn());
const revalidateMock = vi.hoisted(() => vi.fn());
const checkRateLimitMock = vi.hoisted(() => vi.fn());
const ViewerReadOnlyError = vi.hoisted(() => class ViewerReadOnlyError extends Error {});

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: (...args: unknown[]) => ensureUserMock(...args),
}));
vi.mock('@/lib/org-context', () => ({
  assertNotViewer: (...args: unknown[]) => assertNotViewerMock(...args),
  ViewerReadOnlyError,
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
}));
vi.mock('@/app/[locale]/app/listings/[id]/_actions', () => ({
  firstTouchAction: (...args: unknown[]) => firstTouchMock(...args),
  revalidateAfterFirstTouch: (...args: unknown[]) => revalidateMock(...args),
}));

import { POST } from './route';

const listingId = '00000000-0000-4000-8000-000000000001';
const leadId = '00000000-0000-4000-8000-000000000002';

function postReq(body: unknown): Request {
  return new Request('http://x/api/listings/x/first-touch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  ensureUserMock.mockReset().mockResolvedValue({ id: 'agent-1' });
  assertNotViewerMock.mockReset().mockResolvedValue(undefined);
  firstTouchMock.mockReset().mockResolvedValue({
    ok: true,
    conversationId: 'conv-1',
  });
  revalidateMock.mockReset().mockResolvedValue(undefined);
  checkRateLimitMock.mockReset().mockResolvedValue({
    allowed: true,
    retryAfter: 0,
  });
});

it('denies a Viewer before rate limit, body parsing, outbound action, or revalidation', async () => {
  assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());
  const request = new Request('http://x', { method: 'POST', body: '{invalid' });
  const response = await POST(request, {
    params: Promise.resolve({ id: listingId }),
  });
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: 'viewer_read_only' });
  expect(checkRateLimitMock).not.toHaveBeenCalled();
  expect(firstTouchMock).not.toHaveBeenCalled();
  expect(revalidateMock).not.toHaveBeenCalled();
});

it('rate-limits first-touch before the outbound action', async () => {
  checkRateLimitMock.mockResolvedValueOnce({ allowed: false, retryAfter: 42 });
  const response = await POST(postReq({ leadId, text: 'Hi' }), {
    params: Promise.resolve({ id: listingId }),
  });
  expect(response.status).toBe(429);
  expect(await response.json()).toEqual({
    ok: false,
    error: 'rate_limited',
    retryAfter: 42,
  });
  expect(response.headers.get('Retry-After')).toBe('42');
  expect(checkRateLimitMock).toHaveBeenCalledWith('first-touch:agent-1', 10, 60);
  expect(firstTouchMock).not.toHaveBeenCalled();
});

it('returns invalid_body without Zod detail trees', async () => {
  const response = await POST(postReq({ leadId: 'not-a-uuid', text: '' }), {
    params: Promise.resolve({ id: listingId }),
  });
  expect(response.status).toBe(400);
  const body = (await response.json()) as Record<string, unknown>;
  expect(body).toEqual({ ok: false, error: 'invalid_body' });
  expect(body).not.toHaveProperty('detail');
  expect(firstTouchMock).not.toHaveBeenCalled();
});

/**
 * Regression: a still-valid session cookie whose user row is gone (deleted or
 * purged account) must answer 401, never a raw 500.
 *
 * Sessions are JWT with a 7-day maxAge and the edge gate only validates the
 * signature, so `ensureUser()` legitimately throws UnauthenticatedError on a
 * live request. Every authenticated route below must translate that throw into
 * a typed 401 body instead of letting Next render an opaque 500.
 */
import { describe, expect, it, vi } from 'vitest';

class UnauthenticatedError extends Error {
  constructor() {
    super('unauthenticated');
    this.name = 'UnauthenticatedError';
  }
}

vi.mock('@/lib/ensure-user', () => ({
  DEV_BYPASS_ACTIVE: false,
  UnauthenticatedError,
  ensureUser: vi.fn(async () => {
    throw new UnauthenticatedError();
  }),
  ensureUserCached: vi.fn(async () => {
    throw new UnauthenticatedError();
  }),
  syncUserLocale: vi.fn(async () => undefined),
}));

// Nothing below ensureUser() may run, so every collaborator that would spend
// money, hit a provider or touch storage is stubbed to explode if reached.
const unreachable = (name: string) => () => {
  throw new Error(`${name} must not run for an unauthenticated request`);
};

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: unreachable('checkRateLimit'),
  tryAcquireLock: unreachable('tryAcquireLock'),
}));
vi.mock('@/lib/team-access', () => ({
  getAppAccess: unreachable('getAppAccess'),
}));
vi.mock('@/lib/stripe', () => ({
  stripe: {},
  PLAN_MAP: {},
  TOPUP_MAP: {},
}));
vi.mock('@/lib/wa-control', () => ({
  waPublisher: { publishCommand: unreachable('publishCommand') },
}));
vi.mock('@reeltor/storage-notify/r2', () => ({
  presignUpload: unreachable('presignUpload'),
  publicDownload: unreachable('publicDownload'),
  headObject: unreachable('headObject'),
  deleteObject: unreachable('deleteObject'),
  getObjectBuffer: unreachable('getObjectBuffer'),
  putObject: unreachable('putObject'),
}));

interface RouteCase {
  name: string;
  load: () => Promise<Record<string, unknown>>;
  method: string;
  request?: () => Request;
  ctx?: unknown;
}

const req = (url = 'https://app.test/api/x', body?: unknown): Request =>
  new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? '{}' : JSON.stringify(body),
  });

const params = (value: Record<string, string>) => ({
  params: Promise.resolve(value),
});

const CASES: RouteCase[] = [
  { name: 'POST /api/videos', load: () => import('./videos/route'), method: 'POST' },
  {
    name: 'GET /api/videos/[id]',
    load: () => import('./videos/[id]/route'),
    method: 'GET',
    ctx: params({ id: 'v1' }),
  },
  { name: 'POST /api/upload-url', load: () => import('./upload-url/route'), method: 'POST' },
  {
    name: 'POST /api/listings/[id]/video',
    load: () => import('./listings/[id]/video/route'),
    method: 'POST',
    ctx: params({ id: 'l1' }),
  },
  {
    name: 'POST /api/listings/[id]/video/preview',
    load: () => import('./listings/[id]/video/preview/route'),
    method: 'POST',
    ctx: params({ id: 'l1' }),
  },
  {
    name: 'GET /api/listings/[id]/photos',
    load: () => import('./listings/[id]/photos/route'),
    method: 'GET',
    ctx: params({ id: 'l1' }),
  },
  {
    name: 'POST /api/listings/[id]/photos',
    load: () => import('./listings/[id]/photos/route'),
    method: 'POST',
    ctx: params({ id: 'l1' }),
  },
  {
    name: 'PATCH /api/listings/[id]/photos/[photoId]',
    load: () => import('./listings/[id]/photos/[photoId]/route'),
    method: 'PATCH',
    ctx: params({ id: 'l1', photoId: 'p1' }),
  },
  {
    name: 'DELETE /api/listings/[id]/photos/[photoId]',
    load: () => import('./listings/[id]/photos/[photoId]/route'),
    method: 'DELETE',
    ctx: params({ id: 'l1', photoId: 'p1' }),
  },
  {
    name: 'POST /api/listings/[id]/photos/[photoId]/touchup',
    load: () => import('./listings/[id]/photos/[photoId]/touchup/route'),
    method: 'POST',
    ctx: params({ id: 'l1', photoId: 'p1' }),
  },
  {
    name: 'POST /api/listings/[id]/photos/classify',
    load: () => import('./listings/[id]/photos/classify/route'),
    method: 'POST',
    ctx: params({ id: 'l1' }),
  },
  {
    name: 'POST /api/listings/[id]/first-touch',
    load: () => import('./listings/[id]/first-touch/route'),
    method: 'POST',
    ctx: params({ id: 'l1' }),
  },
  {
    name: 'POST /api/ops-assistant/chat',
    load: () => import('./ops-assistant/chat/route'),
    method: 'POST',
  },
  {
    name: 'POST /api/ops-assistant/feedback',
    load: () => import('./ops-assistant/feedback/route'),
    method: 'POST',
  },
  {
    name: 'POST /api/voice-sample/process',
    load: () => import('./voice-sample/process/route'),
    method: 'POST',
  },
  {
    name: 'POST /api/whatsapp/connect',
    load: () => import('./whatsapp/connect/route'),
    method: 'POST',
  },
  {
    name: 'POST /api/whatsapp/disconnect',
    load: () => import('./whatsapp/disconnect/route'),
    method: 'POST',
  },
];

describe('authenticated API routes answer 401 for a stale/orphaned session', () => {
  it.each(CASES)('$name', async ({ load, method, request, ctx }) => {
    const mod = await load();
    const handler = mod[method] as (
      req: Request,
      ctx?: unknown,
    ) => Promise<Response>;
    expect(typeof handler, `${method} is not exported`).toBe('function');

    const res = await handler(request ? request() : req(), ctx);
    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({ error: 'unauthenticated' });
  });
});

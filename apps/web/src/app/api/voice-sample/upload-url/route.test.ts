import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  agentProfile,
  dataCleanupJobs,
  db,
  users,
  workspaceUploadIntents,
} from '@reeltor/db';

// Gate coverage for POST /api/voice-sample/upload-url (L43 subscription gate,
// L2 unauthenticated → 401). The presigner must not mint R2 PUT URLs for an
// unsubscribed user, and an anonymous request must read 401 (not a 500).

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

let mockUserId: string | null;
let rateLimitAllowed = true;

const mockPresignUpload = vi.fn(async () => 'https://r2.example.test/put-url');
const checkRateLimitMock = vi.hoisted(() => vi.fn());
const assertNotViewerMock = vi.hoisted(() => vi.fn());
const ViewerReadOnlyError = vi.hoisted(
  () => class ViewerReadOnlyError extends Error {},
);

vi.mock('@reeltor/storage-notify/r2', () => ({
  presignUpload: (...args: unknown[]) => mockPresignUpload(...(args as [])),
}));
// Fully replace ensure-user (its real module imports @/auth / next-auth, which
// can't load under vitest). Re-declare UnauthenticatedError here so the route's
// `instanceof` check resolves against THIS class (the route imports both names
// from the same mocked module).
vi.mock('@/lib/ensure-user', () => {
  class UnauthenticatedError extends Error {
    constructor() {
      super('unauthenticated');
      this.name = 'UnauthenticatedError';
    }
  }
  return {
    UnauthenticatedError,
    ensureUser: async () => {
      if (mockUserId === null) throw new UnauthenticatedError();
      const [u] = await db.select().from(users).where(eq(users.id, mockUserId));
      if (!u) throw new UnauthenticatedError();
      return u;
    },
  };
});
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
}));
vi.mock('@/lib/org-context', () => ({
  assertNotViewer: (...args: unknown[]) => assertNotViewerMock(...args),
  ViewerReadOnlyError,
}));

import { POST } from './route';

async function seedAgent(): Promise<{ userId: string }> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('seed failed');
  await db.insert(agentProfile).values({
    userId: u.id,
    slug: `agent-${rnd()}`,
    displayName: 'Voice Agent',
  });
  return { userId: u.id };
}

function postReq(body: unknown) {
  return new Request('http://x', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}

const validBody = {
  filename: 'sample.m4a',
  contentType: 'audio/mp4',
  sizeBytes: 1024,
};

describe('POST /api/voice-sample/upload-url — gates', () => {
  beforeEach(async () => {
    await db.delete(workspaceUploadIntents);
    await db.delete(dataCleanupJobs);
    await db.delete(agentProfile);
    await db.delete(users);
    mockPresignUpload.mockClear();
    checkRateLimitMock.mockReset().mockImplementation(async () => ({
      allowed: rateLimitAllowed,
      count: rateLimitAllowed ? 1 : 99,
      retryAfter: 60,
    }));
    assertNotViewerMock.mockReset().mockResolvedValue({ user: { id: mockUserId }, org: null });
    rateLimitAllowed = true;
    mockUserId = '';
  });

  afterEach(async () => {
    await db.delete(workspaceUploadIntents);
    await db.delete(dataCleanupJobs);
  });

  it('returns 401 (not 500) for an unauthenticated request (L2)', async () => {
    mockUserId = null; // ensureUser throws UnauthenticatedError
    const res = await POST(postReq(validBody));
    expect(res.status).toBe(401);
    expect(mockPresignUpload).not.toHaveBeenCalled();
  });

  it('denies a Viewer before rate limiting, access reads, or R2 presigning', async () => {
    const { userId } = await seedAgent();
    mockUserId = userId;
    assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());

    const res = await POST(postReq(validBody));

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'viewer_read_only' });
    expect(checkRateLimitMock).not.toHaveBeenCalled();
    expect(mockPresignUpload).not.toHaveBeenCalled();
  });

  it('mints a presigned URL for a subscribed user with a valid body', async () => {
    const { userId } = await seedAgent();
    mockUserId = userId;
    const res = await POST(postReq(validBody));
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      key: string;
      url: string;
      intentToken: string;
    };
    expect(json.key).toMatch(new RegExp(`^voice-samples/${userId}/`));
    expect(json.url).toBe('https://r2.example.test/put-url');
    expect(json.intentToken).toMatch(/^[0-9a-f-]{36}$/);
    expect(mockPresignUpload).toHaveBeenCalledTimes(1);
    const [intent] = await db.select().from(workspaceUploadIntents)
      .where(eq(workspaceUploadIntents.intentToken, json.intentToken));
    expect(intent).toMatchObject({
      userIdSnapshot: userId,
      objectKey: json.key,
      purpose: 'voice',
      expectedContentType: 'audio/mp4',
      expectedBytes: 1024,
      status: 'issued',
    });
  });
});

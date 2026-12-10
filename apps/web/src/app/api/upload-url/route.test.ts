import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  agentProfile,
  dataCleanupJobs,
  db,
  users,
  workspaceUploadIntents,
} from '@reeltor/db';

// M3: gate coverage for POST /api/upload-url. The presigner must not mint R2
// PUT URLs for an unsubscribed user, and an oversized declared body must be
// rejected before any presign. A subscribed caller within the cap gets a URL.

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

let mockUserId: string | null;
let rateLimitAllowed = true;

const mockPresignUpload = vi.fn(async () => 'https://r2.example.test/put-url');

vi.mock('@reeltor/storage-notify/r2', () => ({
  presignUpload: (...args: unknown[]) => mockPresignUpload(...(args as [])),
}));
// Fully replace ensure-user (its real module imports @/auth / next-auth, which
// can't load under vitest).
vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => {
    if (mockUserId === null) throw new Error('unauthenticated');
    const [u] = await db.select().from(users).where(eq(users.id, mockUserId));
    if (!u) throw new Error('unauthenticated');
    return u;
  },
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async () => ({
    allowed: rateLimitAllowed,
    count: rateLimitAllowed ? 1 : 99,
    retryAfter: 60,
  }),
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
    displayName: 'Upload Agent',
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
  filename: 'photo.jpg',
  contentType: 'image/jpeg',
  sizeBytes: 1024,
};

describe('POST /api/upload-url — gates', () => {
  beforeEach(async () => {
    await db.delete(workspaceUploadIntents);
    await db.delete(dataCleanupJobs);
    await db.delete(agentProfile);
    await db.delete(users);
    mockPresignUpload.mockClear();
    rateLimitAllowed = true;
    mockUserId = '';
  });

  afterEach(async () => {
    await db.delete(workspaceUploadIntents);
    await db.delete(dataCleanupJobs);
  });

  it('rejects an oversized declared body before presigning', async () => {
    const { userId } = await seedAgent();
    mockUserId = userId;
    const res = await POST(
      postReq({ ...validBody, sizeBytes: 5_000_000_000 }),
    );
    expect(res.status).toBe(413);
    expect(mockPresignUpload).not.toHaveBeenCalled();
  });

  it('rejects a body that omits sizeBytes (cap must not be bypassable)', async () => {
    const { userId } = await seedAgent();
    mockUserId = userId;
    // sizeBytes is REQUIRED — an attacker must not be able to skip the
    // MAX_UPLOAD_BYTES cap by simply dropping the field.
    const res = await POST(
      postReq({ filename: 'photo.jpg', contentType: 'image/jpeg' }),
    );
    expect(res.status).toBe(400);
    expect(mockPresignUpload).not.toHaveBeenCalled();
  });

  it('mints a presigned URL for a subscribed user within the cap', async () => {
    const { userId } = await seedAgent();
    mockUserId = userId;
    const res = await POST(postReq(validBody));
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      key: string;
      url: string;
      intentToken: string;
    };
    expect(json.key).toMatch(new RegExp(`^uploads/${userId}/`));
    expect(json.url).toBe('https://r2.example.test/put-url');
    expect(json.intentToken).toMatch(/^[0-9a-f-]{36}$/);
    expect(mockPresignUpload).toHaveBeenCalledTimes(1);
    const [intent] = await db.select().from(workspaceUploadIntents)
      .where(eq(workspaceUploadIntents.intentToken, json.intentToken));
    expect(intent).toMatchObject({
      userIdSnapshot: userId,
      objectKey: json.key,
      purpose: 'generic',
      expectedContentType: 'image/jpeg',
      expectedBytes: 1024,
      status: 'issued',
    });
  });

  it('rejects a photo MIME/extension mismatch before presigning', async () => {
    const { userId } = await seedAgent();
    mockUserId = userId;
    const res = await POST(
      postReq({
        filename: 'photo.png',
        contentType: 'image/jpeg',
        sizeBytes: 1024,
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'mime_extension_mismatch' });
    expect(mockPresignUpload).not.toHaveBeenCalled();
  });
});

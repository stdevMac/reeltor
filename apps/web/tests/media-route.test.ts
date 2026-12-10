/**
 * Tests for GET /api/whatsapp/media/:id
 *
 * Security requirements:
 *   - A message owned by another user → 404 (ownership check prevents leaking).
 *   - An owned message with media → 200 + correct content-type + bytes.
 *   - A malformed (non-UUID) id → 404 (fast reject before DB).
 *   - No media JSONB on the message → 404.
 *   - Unauthenticated caller → 401.
 *
 * Uses real local Postgres (reeltor_test) + mocked R2/ensureUser, following
 * the pattern established in voice-process-route.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  conversations,
  db,
  messages,
  users,
  type User,
} from '@reeltor/db';

// ── mock R2 + ensureUser BEFORE the route module is imported ─────────────────

const mockGetObjectBuffer = vi.fn<(key: string) => Promise<Buffer>>();
let mockUser: User | null = null;

vi.mock('@reeltor/storage-notify/r2', () => ({
  getObjectBuffer: (key: string) => mockGetObjectBuffer(key),
  presignDownload: vi.fn(),
  presignUpload: vi.fn(),
  putObject: vi.fn(),
  putFile: vi.fn(),
  publicAssetUrl: vi.fn(),
  publicDownload: vi.fn(),
}));

class MockUnauthenticatedError extends Error {
  constructor() {
    super('unauthenticated');
    this.name = 'UnauthenticatedError';
  }
}

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => {
    if (!mockUser) throw new MockUnauthenticatedError();
    return mockUser;
  },
  UnauthenticatedError: MockUnauthenticatedError,
}));

// ── helpers ──────────────────────────────────────────────────────────────────

function rnd(): string {
  return Math.random().toString(36).slice(2, 10);
}

async function seedUser(): Promise<User> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('seed user failed');
  return u;
}

async function seedConversation(userId: string): Promise<string> {
  const [conv] = await db
    .insert(conversations)
    .values({
      userId,
      buyerJid: `${rnd()}@s.whatsapp.net`,
      mode: 'auto',
      lastMessageAt: new Date(),
    })
    .returning();
  if (!conv) throw new Error('seed conversation failed');
  return conv.id;
}

async function seedMessage(
  conversationId: string,
  media: Record<string, unknown> | null,
): Promise<string> {
  const [msg] = await db
    .insert(messages)
    .values({
      conversationId,
      direction: 'in',
      bodyText: media ? '[audio message]' : 'hello',
      media,
    })
    .returning();
  if (!msg) throw new Error('seed message failed');
  return msg.id;
}

async function clearAll(): Promise<void> {
  await db.delete(messages);
  await db.delete(conversations);
  await db.delete(users);
}

function makeRequest(id: string): Request {
  return new Request(`http://localhost/api/whatsapp/media/${id}`);
}

// ── tests ────────────────────────────────────────────────────────────────────

describe('GET /api/whatsapp/media/:id', () => {
  beforeEach(async () => {
    await clearAll();
    mockUser = null;
    mockGetObjectBuffer.mockReset();
    vi.resetModules();
  });

  it('returns 401 when caller is not authenticated', async () => {
    const { GET } = await import('../src/app/api/whatsapp/media/[id]/route');
    mockUser = null;
    const res = await GET(makeRequest('00000000-0000-4000-8000-000000000001'), {
      params: Promise.resolve({ id: '00000000-0000-4000-8000-000000000001' }),
    });
    expect(res.status).toBe(401);
  });

  it('returns 404 for a malformed (non-UUID) id', async () => {
    const { GET } = await import('../src/app/api/whatsapp/media/[id]/route');
    mockUser = await seedUser();
    const res = await GET(makeRequest('not-a-uuid'), {
      params: Promise.resolve({ id: 'not-a-uuid' }),
    });
    expect(res.status).toBe(404);
    expect(mockGetObjectBuffer).not.toHaveBeenCalled();
  });

  it('returns 404 when the message belongs to a different user', async () => {
    const { GET } = await import('../src/app/api/whatsapp/media/[id]/route');
    const owner = await seedUser();
    const caller = await seedUser();
    mockUser = caller; // caller is NOT the owner

    const convId = await seedConversation(owner.id);
    const msgId = await seedMessage(convId, {
      kind: 'audio',
      r2Key: 'wa-media/test.ogg',
      mimeType: 'audio/ogg',
    });

    const res = await GET(makeRequest(msgId), {
      params: Promise.resolve({ id: msgId }),
    });
    expect(res.status).toBe(404);
    expect(mockGetObjectBuffer).not.toHaveBeenCalled();
  });

  it('returns 404 when the message has no media JSONB', async () => {
    const { GET } = await import('../src/app/api/whatsapp/media/[id]/route');
    const owner = await seedUser();
    mockUser = owner;

    const convId = await seedConversation(owner.id);
    const msgId = await seedMessage(convId, null);

    const res = await GET(makeRequest(msgId), {
      params: Promise.resolve({ id: msgId }),
    });
    expect(res.status).toBe(404);
  });

  it('returns 200 with the correct content-type and bytes for an owned audio message', async () => {
    const { GET } = await import('../src/app/api/whatsapp/media/[id]/route');
    const owner = await seedUser();
    mockUser = owner;

    const convId = await seedConversation(owner.id);
    const r2Key = `wa-media/${rnd()}.ogg`;
    const msgId = await seedMessage(convId, {
      kind: 'audio',
      r2Key,
      mimeType: 'audio/ogg',
    });

    const fakeBytes = Buffer.from('fake-audio-bytes');
    mockGetObjectBuffer.mockResolvedValue(fakeBytes);

    const res = await GET(makeRequest(msgId), {
      params: Promise.resolve({ id: msgId }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('audio/ogg');
    expect(res.headers.get('cache-control')).toBe('private, max-age=3600');
    expect(mockGetObjectBuffer).toHaveBeenCalledWith(r2Key);

    const body = Buffer.from(await res.arrayBuffer());
    expect(body).toEqual(fakeBytes);
  });

  it('returns 200 with the correct content-type and bytes for an owned image message', async () => {
    const { GET } = await import('../src/app/api/whatsapp/media/[id]/route');
    const owner = await seedUser();
    mockUser = owner;

    const convId = await seedConversation(owner.id);
    const r2Key = `wa-media/${rnd()}.jpg`;
    const msgId = await seedMessage(convId, {
      kind: 'image',
      r2Key,
      mimeType: 'image/jpeg',
    });

    const fakeBytes = Buffer.from('\xff\xd8\xff' + 'fake-jpg');
    mockGetObjectBuffer.mockResolvedValue(fakeBytes);

    const res = await GET(makeRequest(msgId), {
      params: Promise.resolve({ id: msgId }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    // M5: every served-media response carries a sandbox CSP so a direct
    // navigation to the media URL cannot execute script / load plugins.
    expect(res.headers.get('content-security-policy')).toBe(
      "default-src 'none'; sandbox",
    );
    expect(mockGetObjectBuffer).toHaveBeenCalledWith(r2Key);

    const body = Buffer.from(await res.arrayBuffer());
    expect(body).toEqual(fakeBytes);
  });

  it('returns 404 for an owned audio message whose media has no r2Key', async () => {
    const { GET } = await import('../src/app/api/whatsapp/media/[id]/route');
    const owner = await seedUser();
    mockUser = owner;

    const convId = await seedConversation(owner.id);
    // media JSONB has kind:'audio' but no r2Key — the route must reject it
    const msgId = await seedMessage(convId, { kind: 'audio' });

    const res = await GET(makeRequest(msgId), {
      params: Promise.resolve({ id: msgId }),
    });
    expect(res.status).toBe(404);
    expect(mockGetObjectBuffer).not.toHaveBeenCalled();
  });

  it('does NOT serve a stored image/svg+xml inline (XSS guard)', async () => {
    const { GET } = await import('../src/app/api/whatsapp/media/[id]/route');
    const owner = await seedUser();
    mockUser = owner;

    const convId = await seedConversation(owner.id);
    const r2Key = `wa-media/${rnd()}.svg`;
    const msgId = await seedMessage(convId, {
      kind: 'image',
      r2Key,
      mimeType: 'image/svg+xml',
    });

    mockGetObjectBuffer.mockResolvedValue(
      Buffer.from('<svg onload="alert(1)"></svg>'),
    );

    const res = await GET(makeRequest(msgId), {
      params: Promise.resolve({ id: msgId }),
    });

    // Either rejected (415) or served as a non-inline attachment — never an
    // inline image/svg+xml that the browser would execute.
    expect(res.headers.get('content-type')).not.toBe('image/svg+xml');
    if (res.status === 200) {
      expect(res.headers.get('content-type')).toBe('application/octet-stream');
      expect(res.headers.get('content-disposition')).toMatch(/^attachment/);
    } else {
      expect(res.status).toBe(415);
    }
  });

  it('does NOT serve stored text/html inline (XSS guard)', async () => {
    const { GET } = await import('../src/app/api/whatsapp/media/[id]/route');
    const owner = await seedUser();
    mockUser = owner;

    const convId = await seedConversation(owner.id);
    const r2Key = `wa-media/${rnd()}.html`;
    const msgId = await seedMessage(convId, {
      kind: 'document',
      r2Key,
      mimeType: 'text/html',
    });

    mockGetObjectBuffer.mockResolvedValue(
      Buffer.from('<script>alert(1)</script>'),
    );

    const res = await GET(makeRequest(msgId), {
      params: Promise.resolve({ id: msgId }),
    });

    expect(res.headers.get('content-type')).not.toBe('text/html');
    if (res.status === 200) {
      expect(res.headers.get('content-type')).toBe('application/octet-stream');
      expect(res.headers.get('content-disposition')).toMatch(/^attachment/);
    } else {
      expect(res.status).toBe(415);
    }
  });

  it('serves an allowlisted image/png inline (unchanged)', async () => {
    const { GET } = await import('../src/app/api/whatsapp/media/[id]/route');
    const owner = await seedUser();
    mockUser = owner;

    const convId = await seedConversation(owner.id);
    const r2Key = `wa-media/${rnd()}.png`;
    const msgId = await seedMessage(convId, {
      kind: 'image',
      r2Key,
      mimeType: 'image/png',
    });

    const fakeBytes = Buffer.from('\x89PNG' + 'fake-png');
    mockGetObjectBuffer.mockResolvedValue(fakeBytes);

    const res = await GET(makeRequest(msgId), {
      params: Promise.resolve({ id: msgId }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('content-disposition') ?? '').not.toMatch(
      /^attachment/,
    );

    const body = Buffer.from(await res.arrayBuffer());
    expect(body).toEqual(fakeBytes);
  });

  it('serves an allowlisted audio/ogg inline (unchanged)', async () => {
    const { GET } = await import('../src/app/api/whatsapp/media/[id]/route');
    const owner = await seedUser();
    mockUser = owner;

    const convId = await seedConversation(owner.id);
    const r2Key = `wa-media/${rnd()}.ogg`;
    const msgId = await seedMessage(convId, {
      kind: 'audio',
      r2Key,
      mimeType: 'audio/ogg',
    });

    const fakeBytes = Buffer.from('OggS' + 'fake-ogg');
    mockGetObjectBuffer.mockResolvedValue(fakeBytes);

    const res = await GET(makeRequest(msgId), {
      params: Promise.resolve({ id: msgId }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('audio/ogg');
    expect(res.headers.get('content-disposition') ?? '').not.toMatch(
      /^attachment/,
    );

    const body = Buffer.from(await res.arrayBuffer());
    expect(body).toEqual(fakeBytes);
  });

  it('returns 404 when R2 throws (missing object)', async () => {
    const { GET } = await import('../src/app/api/whatsapp/media/[id]/route');
    const owner = await seedUser();
    mockUser = owner;

    const convId = await seedConversation(owner.id);
    const msgId = await seedMessage(convId, {
      kind: 'audio',
      r2Key: 'wa-media/missing.ogg',
      mimeType: 'audio/ogg',
    });

    mockGetObjectBuffer.mockRejectedValue(new Error('NoSuchKey'));

    const res = await GET(makeRequest(msgId), {
      params: Promise.resolve({ id: msgId }),
    });
    expect(res.status).toBe(404);
  });
});

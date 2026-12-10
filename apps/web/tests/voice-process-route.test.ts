import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  agentProfile,
  conversations,
  db,
  leads,
  listingPhotos,
  listings,
  matchScores,
  messages,
  issueWorkspaceUploadIntent,
  users,
} from '@reeltor/db';

// Track 6 — feature-flag + tenant-scope behaviour for /api/voice-sample/process.
//
// We can't exercise real R2 / Gemini here without credentials, so we lean on
// the VOICE_TONE_STUB=1 escape hatch and a mocked R2 getObjectBuffer.

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedAgent(): Promise<{ userId: string }> {
  const [u] = await db
    .insert(users)
    .values({
      email: `${rnd()}@test.local`,
    })
    .returning();
  if (!u) throw new Error('seed failed');
  await db.insert(agentProfile).values({
    userId: u.id,
    slug: `agent-${rnd()}`,
    displayName: 'Voice Agent',
    personalWhatsappE164: '+5491155556666',
  });
  return { userId: u.id };
}

async function issueVoiceIntent(
  userId: string,
  key: string,
  contentType = 'audio/m4a',
  expectedBytes = 1024,
): Promise<string> {
  const intent = await issueWorkspaceUploadIntent(userId, {
    purpose: 'voice',
    objectKey: key,
    expectedContentType: contentType,
    expectedBytes,
    expiresInMs: 600_000,
  });
  return intent.intentToken;
}

// Mock R2 + ensureUser before the route module is imported.
const mockGetObjectBuffer = vi.fn();
let mockUserId: string;

vi.mock('@reeltor/storage-notify/r2', () => ({
  getObjectBuffer: (key: string) => mockGetObjectBuffer(key),
  presignDownload: vi.fn(),
  presignUpload: vi.fn(),
}));

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => {
    const [u] = await db.select().from(users).where(eq(users.id, mockUserId));
    if (!u) throw new Error('user not found');
    return u;
  },
}));

// Paid-AI guards: allow by default; individual tests flip these to assert the
// 429 / 402 short-circuits land before any R2/Gemini work.
let rateLimitAllowed = true;
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async () => ({
    allowed: rateLimitAllowed,
    count: rateLimitAllowed ? 1 : 99,
    retryAfter: 60,
  }),
}));

describe('POST /api/voice-sample/process (Track 6)', () => {
  beforeEach(async () => {
    await db.delete(matchScores);
    await db.delete(leads);
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(listingPhotos);
    await db.delete(listings);
    await db.delete(agentProfile);
    await db.delete(users);
    mockGetObjectBuffer.mockReset();
    rateLimitAllowed = true;
    delete process.env.ENABLE_VOICE_TONE;
    delete process.env.VOICE_TONE_STUB;
  });

  afterEach(() => {
    delete process.env.ENABLE_VOICE_TONE;
    delete process.env.VOICE_TONE_STUB;
  });

  it('returns 503 when ENABLE_VOICE_TONE is unset', async () => {
    const { userId } = await seedAgent();
    mockUserId = userId;

    const { POST } = await import(
      '../src/app/api/voice-sample/process/route'
    );
    const req = new Request('http://localhost/api/voice-sample/process', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        key: `voice-samples/${userId}/x.m4a`,
        contentType: 'audio/m4a',
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(503);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe('feature_disabled');
  });

  it('refuses keys outside the caller\'s namespace (403)', async () => {
    const a = await seedAgent();
    const b = await seedAgent();
    mockUserId = a.userId;
    process.env.ENABLE_VOICE_TONE = '1';
    process.env.VOICE_TONE_STUB = '1';

    const { POST } = await import(
      '../src/app/api/voice-sample/process/route'
    );
    const intentToken = await issueVoiceIntent(
      a.userId,
      `voice-samples/${a.userId}/unused.m4a`,
    );
    const req = new Request('http://localhost/api/voice-sample/process', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        // key belongs to user B, but caller is user A
        key: `voice-samples/${b.userId}/x.m4a`,
        contentType: 'audio/m4a',
        intentToken,
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(403);
    expect(mockGetObjectBuffer).not.toHaveBeenCalled();
  });

  it('rejects a contentType outside the allow-list with 415 (no R2 egress)', async () => {
    const { userId } = await seedAgent();
    mockUserId = userId;
    process.env.ENABLE_VOICE_TONE = '1';
    process.env.VOICE_TONE_STUB = '1';

    const { POST } = await import(
      '../src/app/api/voice-sample/process/route'
    );
    const key = `voice-samples/${userId}/x.m4a`;
    const intentToken = await issueVoiceIntent(userId, key);
    const req = new Request('http://localhost/api/voice-sample/process', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        // in-namespace key, but a bogus content type the upload-url route would
        // never have presigned.
        key,
        contentType: 'application/x-evil',
        intentToken,
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(415);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe('unsupported_content_type');
    // Re-validation happens before pulling the sample from R2.
    expect(mockGetObjectBuffer).not.toHaveBeenCalled();
  });

  it('writes the stub summary to agent_profile.tone_summary when VOICE_TONE_STUB=1', async () => {
    const { userId } = await seedAgent();
    mockUserId = userId;
    process.env.ENABLE_VOICE_TONE = '1';
    process.env.VOICE_TONE_STUB = '1';
    // Stub path doesn't actually call the Gemini API but does still pull from
    // R2 — return a small buffer.
    mockGetObjectBuffer.mockResolvedValue(Buffer.from('fake audio'));

    const { POST } = await import(
      '../src/app/api/voice-sample/process/route'
    );
    const key = `voice-samples/${userId}/${rnd()}.m4a`;
    const intentToken = await issueVoiceIntent(userId, key, 'audio/m4a', 10);
    const req = new Request('http://localhost/api/voice-sample/process', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, contentType: 'audio/m4a', intentToken }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      toneSummary: string;
      stub: boolean;
    };
    expect(json.ok).toBe(true);
    expect(json.stub).toBe(true);
    expect(json.toneSummary).toMatch(/stubbed/i);

    const [row] = await db
      .select()
      .from(agentProfile)
      .where(eq(agentProfile.userId, userId));
    expect(row?.toneSummary).toBe(json.toneSummary);
    expect(row?.voiceSampleR2Key).toBe(key);
  });

  it('returns 413 when the R2 object is larger than the cap', async () => {
    const { userId } = await seedAgent();
    mockUserId = userId;
    process.env.ENABLE_VOICE_TONE = '1';
    process.env.VOICE_TONE_STUB = '1';
    // 10 MB + 1 — over the cap.
    mockGetObjectBuffer.mockResolvedValue(
      Buffer.alloc(10 * 1024 * 1024 + 1, 0),
    );

    const { POST } = await import(
      '../src/app/api/voice-sample/process/route'
    );
    const key = `voice-samples/${userId}/big.m4a`;
    const intentToken = await issueVoiceIntent(userId, key);
    const req = new Request('http://localhost/api/voice-sample/process', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        key,
        contentType: 'audio/m4a',
        intentToken,
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(413);
    const [row] = await db
      .select()
      .from(agentProfile)
      .where(eq(agentProfile.userId, userId));
    expect(row?.toneSummary).toBeNull();
  });

  it('returns 429 (no R2/Gemini work) when the per-user rate limit is exceeded', async () => {
    const { userId } = await seedAgent();
    mockUserId = userId;
    process.env.ENABLE_VOICE_TONE = '1';
    process.env.VOICE_TONE_STUB = '1';
    rateLimitAllowed = false;

    const { POST } = await import(
      '../src/app/api/voice-sample/process/route'
    );
    const req = new Request('http://localhost/api/voice-sample/process', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        key: `voice-samples/${userId}/x.m4a`,
        contentType: 'audio/m4a',
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('60');
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe('rate_limited');
    // Gate fires before pulling the sample from R2.
    expect(mockGetObjectBuffer).not.toHaveBeenCalled();
  });

  it('returns 400 on a malformed body', async () => {
    const { userId } = await seedAgent();
    mockUserId = userId;
    process.env.ENABLE_VOICE_TONE = '1';
    process.env.VOICE_TONE_STUB = '1';

    const { POST } = await import(
      '../src/app/api/voice-sample/process/route'
    );
    const req = new Request('http://localhost/api/voice-sample/process', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: '', contentType: '' }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });
});

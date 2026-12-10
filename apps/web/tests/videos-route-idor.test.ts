/**
 * T1 (HIGH IDOR): POST /api/videos persists client-supplied `sourcePhotos`
 * verbatim; the worker later resolves each key to a public asset URL Veo
 * fetches. Without a namespace guard an authenticated tenant could pass another
 * tenant's `uploads/<otherId>/...` key and bake the victim's private upload into
 * the attacker's public /v video.
 *
 * This guards: a foreign-namespaced key 400s and inserts NOTHING; the caller's
 * own keys still succeed (row, debit, and outbox intent inserted). Mirrors the
 * listings/[id]/photos isOwnUploadKey guard.
 *
 * Real Postgres (reeltor_test). Mocks:
 *  - @/lib/ensure-user        → controls the active user
 *  - @/lib/rate-limit         → always allowed
 *  - @/lib/queue              → fails the test if direct publication regresses
 *  - @/lib/team-access → always hasAccess
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { eq } from 'drizzle-orm';

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => {
    if (!currentUser) throw new Error('test: no current user');
    return currentUser;
  },
  UnauthenticatedError: class UnauthenticatedError extends Error {},
}));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async () => ({ allowed: true, retryAfter: 0 }),
}));

const { enqueueVideo, removeVideoJob } = vi.hoisted(() => ({
  enqueueVideo: vi.fn(async () => undefined),
  removeVideoJob: vi.fn(async () => undefined),
}));
vi.mock('@/lib/queue', () => ({ enqueueVideo, removeVideoJob }));

vi.mock('@/lib/team-access', () => ({
  getAppAccess: async () => ({ hasAccess: true, hasMediaSpendAccess: true }),
}));

const checkUploadedObjectSizeMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/upload-object-size', () => ({
  checkUploadedObjectSize: checkUploadedObjectSizeMock,
}));

import {
  db,
  jobOutbox,
  users,
  videos,
  type User,
} from '@reeltor/db';
import { POST } from '../src/app/api/videos/route';

let currentUser: User | null = null;

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedUserWithCredits(_videoCredits = 2): Promise<User> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('seed user failed');
  return u;
}

function makeRequest(sourcePhotos: string[]): Request {
  return new Request('http://localhost/api/videos', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      inputType: 'upload',
      sourcePhotos,
      vibe: 'cinematic',
      voiceover: false,
    }),
  });
}

beforeAll(async () => {
  await db.select().from(users).limit(1);
});

beforeEach(async () => {
  currentUser = null;
  enqueueVideo.mockClear();
  removeVideoJob.mockClear();
  checkUploadedObjectSizeMock.mockReset();
  checkUploadedObjectSizeMock.mockResolvedValue({ ok: true, sizeBytes: 1 });
  await db.delete(jobOutbox);
  await db.delete(videos);
  await db.delete(users);
});

afterAll(async () => {
  await db.delete(jobOutbox);
  await db.delete(videos);
  await db.delete(users);
});

describe('POST /api/videos — sourcePhotos IDOR guard (T1)', () => {
  it('rejects a foreign-namespaced sourcePhotos key with 400 and inserts nothing', async () => {
    const u = await seedUserWithCredits(2);
    currentUser = u;

    const res = await POST(
      makeRequest([`uploads/${rnd()}/${rnd()}-victim.jpg`]),
    );

    expect(res.status).toBe(400);
    expect((await res.json()) as { error: string }).toEqual({
      error: 'invalid_key',
    });

    // No row inserted, no credit spent, and no durable work intent.
    const rows = await db.select().from(videos).where(eq(videos.userId, u.id));
    expect(rows).toHaveLength(0);
    expect(await db.select().from(jobOutbox)).toHaveLength(0);
    expect(enqueueVideo).not.toHaveBeenCalled();
  });

  it("accepts the caller's own-namespaced sourcePhotos key (row inserted)", async () => {
    const u = await seedUserWithCredits(2);
    currentUser = u;

    const ownKey = `uploads/${u.id}/${rnd()}-mine.jpg`;
    const res = await POST(makeRequest([ownKey]));

    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string };
    expect(body.id).toBeTruthy();

    const rows = await db.select().from(videos).where(eq(videos.userId, u.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.sourcePhotos).toEqual([ownKey]);
    const intents = await db.select().from(jobOutbox);
    expect(intents).toHaveLength(1);
    expect(intents[0]).toMatchObject({
      status: 'pending',
      dedupeKey: `process-video_${body.id}_${rows[0]?.attemptToken}`,
      payload: { videoId: body.id, attemptToken: rows[0]?.attemptToken },
    });
    expect(enqueueVideo).not.toHaveBeenCalled();
  });
});

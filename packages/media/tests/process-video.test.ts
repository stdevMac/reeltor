import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Unit tests for processVideo reliability fixes (C1, C2, H1).
 *
 * These tests mock all external dependencies (DB, R2, Veo, etc.) so we can
 * verify the control-flow changes in isolation.
 */

// ── Hoisted mocks (available inside vi.mock factories) ──────────────────────
const {
  mockWhere,
  mockDbUpdate,
  mockDbSet,
  mockDbInsert,
  mockUploadToStreamable,
  mockDeleteStreamableVideo,
  mockPersistVideoOutputs,
  mockResolveBrandName,
  mockResolveBrandLogoKey,
} = vi.hoisted(() => ({
  mockWhere: vi.fn(),
  mockDbUpdate: vi.fn(),
  mockDbSet: vi.fn(),
  mockDbInsert: vi.fn(),
  mockUploadToStreamable: vi.fn(),
  mockDeleteStreamableVideo: vi.fn(),
  mockPersistVideoOutputs: vi.fn().mockResolvedValue({
    masterKey: 'videos/vid-1/master.mp4',
    portraitKey: 'videos/vid-1/portrait.mp4',
    key9x16: 'videos/vid-1/9x16.mp4',
    key1x1: 'videos/vid-1/1x1.mp4',
    streamableUrl: 'https://streamable.com/abc123',
  }),
  mockResolveBrandName: vi.fn().mockResolvedValue(null),
  mockResolveBrandLogoKey: vi.fn().mockResolvedValue(null),
}));

// ── Mock @reeltor/db ────────────────────────────────────────────────────────
vi.mock('@reeltor/db', () => {
  const set = vi.fn().mockImplementation((...args: unknown[]) => {
    mockDbSet(...args);
    return {
      where: vi.fn().mockReturnValue({
        returning: vi.fn().mockResolvedValue([{ id: 'vid-1' }]),
      }),
    };
  });
  // mockWhere is used two ways:
  //   1. Direct await (video/user/agentProfile lookups) via mockResolvedValueOnce
  //   2. .limit(1) chain (funnelEvents lookup) — handled by returning a thenable with .limit()
  // We wrap mockWhere so callers that chain .limit() still get a resolved value,
  // while callers that await directly (mockResolvedValueOnce) also work.
  const wrappedWhere = vi.fn((...args: unknown[]) => {
    const result = mockWhere(...args);
    // If a one-time resolved value is set (mockResolvedValueOnce), result is a Promise.
    // Attach .limit() so the funnelEvents chain works.
    if (result && typeof (result as Promise<unknown>).then === 'function') {
      (
        result as Promise<unknown> & { limit: (n: number) => Promise<unknown> }
      ).limit = vi.fn().mockResolvedValue([]);
      return result;
    }
    // Default: return an object with limit (for calls that don't use mockResolvedValueOnce)
    return { limit: vi.fn().mockResolvedValue([]) };
  });
  const from = vi.fn().mockReturnValue({ where: wrappedWhere });
  const returning = vi.fn().mockResolvedValue([{ id: 'step-1' }]);
  const values = vi.fn().mockReturnValue({ returning });

  return {
    db: {
      select: vi.fn().mockReturnValue({ from }),
      insert: vi.fn().mockReturnValue({ values }),
      update: vi.fn().mockImplementation(() => {
        mockDbUpdate();
        return { set };
      }),
    },
    eq: vi.fn(),
    videos: { id: 'id', userId: 'userId' },
    users: { id: 'id' },
    jobSteps: { id: 'id' },
    agentProfile: { userId: 'userId' },
    funnelEvents: { id: 'id', userId: 'userId', kind: 'kind' },
    resolveBrandName: mockResolveBrandName,
    resolveBrandLogoKey: mockResolveBrandLogoKey,
    recordMediaAiDisclosure: vi.fn().mockResolvedValue(undefined),
    loadWhatsappPairing: vi.fn().mockResolvedValue({ publicE164: '+5491100000001' }),
  };
});

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  and: vi.fn(),
  isNull: vi.fn(),
}));

// ── Mock pipeline modules ───────────────────────────────────────────────────
vi.mock('../src/ingest/from-upload', () => ({
  ingestFromUpload: vi.fn().mockResolvedValue({
    photos: [
      'photos/1.jpg',
      'photos/2.jpg',
      'photos/3.jpg',
      'photos/4.jpg',
      'photos/5.jpg',
    ],
    listingMeta: {
      address: '123 Test St',
      price: 'USD 500,000',
      beds: 3,
      baths: 2,
    },
  }),
}));

vi.mock('../src/veo', () => ({
  buildPrompt: vi.fn().mockReturnValue('test prompt'),
  generateClip: vi.fn().mockResolvedValue({ localPath: '/tmp/test-clip.mp4' }),
}));

vi.mock('../src/voiceover', () => ({
  generateVoiceover: vi.fn().mockResolvedValue('/tmp/test-vo.mp3'),
}));

vi.mock('../src/overlay', () => ({
  renderOverlayPng: vi.fn().mockResolvedValue(Buffer.from('overlay')),
}));

vi.mock('../src/closing-card', () => ({
  renderClosingCardPng: vi.fn().mockResolvedValue(Buffer.from('closing')),
}));

vi.mock('../src/music', () => ({
  getMusicTrack: vi.fn().mockReturnValue(null),
  beatsFromBpm: vi.fn().mockReturnValue([]),
  loadLocalMusicTrack: vi.fn().mockResolvedValue(null),
}));

vi.mock('../src/assemble', () => ({
  assemble: vi.fn().mockResolvedValue({
    master16x9Path: '/tmp/master.mp4',
    portrait9x16Path: '/tmp/portrait.mp4',
    square1x1Path: '/tmp/square.mp4',
  }),
  blackFramePercent: vi.fn().mockResolvedValue(0),
  probeClip: vi
    .fn()
    .mockResolvedValue({ durationSeconds: 6, width: 1920, height: 1080 }),
  FFPROBE_PATH: '/usr/bin/ffprobe',
}));

vi.mock('../src/whatsapp-cut', () => ({
  renderWhatsAppCut: vi.fn().mockResolvedValue({
    path: '/tmp/whatsapp.mp4',
    bytes: 1_000_000,
    durationSeconds: 25,
  }),
}));

vi.mock('../src/quality-gate', () => ({
  evaluateClip: vi.fn().mockReturnValue({ ok: true }),
  evaluateMaster: vi.fn().mockReturnValue({ ok: true }),
}));

vi.mock('@reeltor/storage-notify/r2', () => ({
  putFile: vi.fn().mockResolvedValue(undefined),
  putObject: vi.fn().mockResolvedValue(undefined),
  getObjectBuffer: vi.fn().mockResolvedValue(Buffer.from('image')),
  // Soft-fail derivatives best-effort-delete the rejected R2 keys after nulling
  // the video columns (M3-video).
  deleteObject: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../src/video-output-persistence', () => ({
  persistVideoOutputs: mockPersistVideoOutputs,
}));

vi.mock('@reeltor/storage-notify/notify', () => ({
  notifyVideoReady: vi.fn().mockResolvedValue(undefined),
  notifyVideoFailed: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../src/env', () => ({
  env: {
    APP_URL: 'http://localhost:3000',
    VIDEO_ENGINE: 'openrouter',
    OPENROUTER_VIDEO_MODEL: 'google/veo-3.1-fast',
  },
}));

// Keep existing Veo retryability tests exercising the openrouter engine path.
process.env.VIDEO_ENGINE = 'openrouter';

// Prevent real fs.unlink / fs.rm from touching things
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    unlink: vi.fn().mockResolvedValue(undefined),
    rm: vi.fn().mockResolvedValue(undefined),
  };
});

// ── Import after mocks ──────────────────────────────────────────────────────
import { processVideo } from '../src/process-video';
import { ingestFromUpload as ingest } from '../src/ingest/from-upload';
import { generateClip } from '../src/veo';
import { renderClosingCardPng } from '../src/closing-card';
import { evaluateClip, evaluateMaster } from '../src/quality-gate';
import { assemble } from '../src/assemble';
import { notifyVideoReady, notifyVideoFailed } from '@reeltor/storage-notify/notify';
import { deleteObject } from '@reeltor/storage-notify/r2';

beforeEach(() => {
  mockPersistVideoOutputs.mockImplementation(async () => {
    // The real helper atomically writes this state; preserve that observable
    // boundary in processVideo's unit tests without mocking its internals.
    mockDbSet({ status: 'ready' });
    return {
      masterKey: 'videos/vid-1/master.mp4',
      portraitKey: 'videos/vid-1/portrait.mp4',
      key9x16: 'videos/vid-1/9x16.mp4',
      key1x1: 'videos/vid-1/1x1.mp4',
      streamableUrl: 'https://streamable.com/abc123',
    };
  });
});

// Helper to set up what db.select().from().where() returns for the video + user + profile rows
function mockVideoRow(overrides: Record<string, unknown> = {}) {
  const video = {
    id: 'vid-1',
    userId: 'user-1',
    status: 'queued',
    inputType: 'upload',
    sourceUrl: 'https://example.com/listing',
    sourcePhotos: ['photos/1.jpg', 'photos/2.jpg', 'photos/3.jpg', 'photos/4.jpg', 'photos/5.jpg'],
    listingMeta: null,
    vibe: 'cinematic',
    voiceover: false,
    musicTrackId: null,
    ...overrides,
  };
  const user = {
    id: 'user-1',
    email: 'test@example.com',
    brandName: null,
  };
  // First call: video lookup; Second call: user lookup; Third call: agentProfile
  mockWhere
    .mockResolvedValueOnce([video])
    .mockResolvedValueOnce([user])
    .mockResolvedValueOnce([]);
}

describe('processVideo — attempt state fence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUploadToStreamable.mockResolvedValue({
      shortcode: 'abc123',
      url: 'https://streamable.com/abc123',
    });
  });

  it('skips videos with completed status', async () => {
    mockWhere.mockResolvedValueOnce([{ id: 'vid-1', status: 'ready' }]);
    await processVideo('vid-1');
    // Should have returned early — db.update should not have been called
    expect(mockDbUpdate).not.toHaveBeenCalled();
  });

  it('skips a stale queued job from an older paid attempt', async () => {
    mockWhere.mockResolvedValueOnce([
      {
        id: 'vid-1',
        status: 'queued',
        attemptToken: 'current-attempt',
      },
    ]);

    await processVideo('vid-1', { attemptToken: 'stale-attempt' });

    expect(mockDbUpdate).not.toHaveBeenCalled();
    expect(ingest).not.toHaveBeenCalled();
    expect(generateClip).not.toHaveBeenCalled();
  });

  it('processes videos with queued status', async () => {
    mockVideoRow({ status: 'queued' });
    await processVideo('vid-1');
    // Should have completed — db.update was called (at least for set processing)
    expect(mockDbUpdate).toHaveBeenCalled();
  });

  it('never resurrects a refunded failed attempt when an old job replays', async () => {
    // This path returns after the first lookup, so queue only that result. The
    // test mock's one-shot queue survives clearAllMocks and would otherwise
    // leak the unused user/profile rows into later tests.
    mockWhere.mockResolvedValueOnce([
      { id: 'vid-1', status: 'failed', attemptToken: 'attempt-current' },
    ]);
    await processVideo('vid-1');
    expect(mockDbUpdate).not.toHaveBeenCalled();
    expect(ingest).not.toHaveBeenCalled();
    expect(generateClip).not.toHaveBeenCalled();
  });

  it('generates exactly one clip per source photo (no padding)', async () => {
    mockVideoRow({ status: 'queued' });
    // Three photos in, three clips out — the API sends the agent's selection,
    // and the pipeline animates each once instead of padding to a fixed count.
    vi.mocked(ingest).mockResolvedValueOnce({
      photos: ['p/1.jpg', 'p/2.jpg', 'p/3.jpg'],
      listingMeta: { address: '123 Test St', price: 'USD 100,000' },
    });
    await processVideo('vid-1');
    expect(vi.mocked(generateClip)).toHaveBeenCalledTimes(3);
    // The number buyers write to: the personal one is private.
    expect(vi.mocked(renderClosingCardPng).mock.calls[0]![0].phone).toBe('+5491100000001');
  });
});

describe('processVideo — terminal finalization belongs to the worker CAS', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ingest throws before the agentProfile select, so only the video + user
  // lookups run — queue exactly those two so the once-queue stays aligned for
  // the next test (vi.clearAllMocks does not drain mockResolvedValueOnce).
  function mockFailingIngest() {
    const video = {
      id: 'vid-1',
      userId: 'user-1',
      status: 'queued',
      inputType: 'upload',
      sourceUrl: 'https://example.com/listing',
      sourcePhotos: ['photos/1.jpg', 'photos/2.jpg', 'photos/3.jpg', 'photos/4.jpg', 'photos/5.jpg'],
      listingMeta: null,
      vibe: 'cinematic',
      voiceover: false,
      musicTrackId: null,
    };
    const user = { id: 'user-1', email: 'test@example.com', brandName: null };
    mockWhere.mockResolvedValueOnce([video]).mockResolvedValueOnce([user]);
    vi.mocked(ingest).mockRejectedValueOnce(new Error('boom'));
  }

  it('does not notify directly on a retryable attempt', async () => {
    mockFailingIngest();
    await expect(
      processVideo('vid-1', { isFinalAttempt: false }),
    ).rejects.toThrow('boom');
    expect(notifyVideoFailed).not.toHaveBeenCalled();
  });

  it('leaves final notification and failure claiming to the worker CAS', async () => {
    mockFailingIngest();
    await expect(
      processVideo('vid-1', { isFinalAttempt: true }),
    ).rejects.toThrow('boom');
    expect(notifyVideoFailed).not.toHaveBeenCalled();
  });
});

describe('processVideo — retry only before clips are billed', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUploadToStreamable.mockResolvedValue({
      shortcode: 'abc123',
      url: 'https://streamable.com/abc123',
    });
  });

  // Queue only the video + user lookups — a clip-generation failure happens
  // before the agentProfile select, so don't over-queue the once-chain.
  function mockVideoUserOnly() {
    const video = {
      id: 'vid-1',
      userId: 'user-1',
      status: 'queued',
      inputType: 'upload',
      sourceUrl: 'https://example.com/listing',
      sourcePhotos: ['photos/1.jpg', 'photos/2.jpg', 'photos/3.jpg', 'photos/4.jpg', 'photos/5.jpg'],
      listingMeta: null,
      vibe: 'cinematic',
      voiceover: false,
      musicTrackId: null,
    };
    const user = { id: 'user-1', email: 'test@example.com', brandName: null };
    mockWhere.mockResolvedValueOnce([video]).mockResolvedValueOnce([user]);
  }

  it('marks clip-generation failures retryable and does NOT email mid-retry', async () => {
    mockVideoUserOnly();
    vi.mocked(generateClip).mockRejectedValueOnce(new Error('veo 503'));

    const err = await processVideo('vid-1', { isFinalAttempt: false }).catch(
      (e) => e,
    );

    expect(err).toBeInstanceOf(Error);
    // Failure before clips are billed → a fresh attempt may help.
    expect((err as { retryable?: boolean }).retryable).toBe(true);
    // Not the final attempt and still retryable → no agent email yet.
    expect(notifyVideoFailed).not.toHaveBeenCalled();
  });

  it('marks a Veo poll-timeout on the FIRST clip non-retryable (L39 — no re-bill)', async () => {
    mockVideoUserOnly();
    // A poll-timeout can leave a generation that completes (and bills) on the
    // provider AFTER we stop polling, with no idempotency key on the submit. If
    // retried, generateClip POSTs a brand-new generation → double bill. veo.ts
    // marks the timeout retryable:false; processVideo must honor it even though
    // no clip has landed (clipsDone is still false).
    vi.mocked(generateClip).mockRejectedValueOnce(
      Object.assign(new Error('video: timeout after 480s'), {
        retryable: false,
      }),
    );

    const err = await processVideo('vid-1', { isFinalAttempt: false }).catch(
      (e) => e,
    );

    expect(err).toBeInstanceOf(Error);
    expect((err as { retryable?: boolean }).retryable).toBe(false);
    // The worker's terminal CAS owns failure notification.
    expect(notifyVideoFailed).not.toHaveBeenCalled();
  });

  it('marks a mid-loop clip failure (>=1 clip already billed) non-retryable', async () => {
    mockVideoUserOnly();
    // First clip generates (and is billed), the SECOND clip throws — a BullMQ
    // retry would re-run the whole loop and re-bill clip 1. The sunk-spend flag
    // must flip the moment the first clip lands, so this failure is permanent.
    vi.mocked(generateClip)
      .mockResolvedValueOnce({ localPath: '/tmp/clip-1.mp4' })
      .mockRejectedValueOnce(new Error('veo 503 on clip 2'));

    const err = await processVideo('vid-1', { isFinalAttempt: false }).catch(
      (e) => e,
    );

    expect(err).toBeInstanceOf(Error);
    // One clip already cost money → never retry (refund, don't re-bill).
    expect((err as { retryable?: boolean }).retryable).toBe(false);
    expect(notifyVideoFailed).not.toHaveBeenCalled();
  });

  it('marks first-photo quality re-roll exhaustion non-retryable (clip was still billed)', async () => {
    mockVideoUserOnly();
    // The first photo's clip generates (BILLED on each generateClip return) but
    // never passes the quality gate, so re-rolls exhaust and the loop throws.
    // Even though zero clips were ACCEPTED, real Veo spend was incurred — the
    // failure must be non-retryable so a retry doesn't re-bill the re-rolls.
    vi.mocked(evaluateClip).mockReturnValue({ ok: false, reason: 'too dark' });
    try {
      const err = await processVideo('vid-1', { isFinalAttempt: false }).catch(
        (e) => e,
      );
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toMatch(/re-rolls exceeded/);
      expect((err as { retryable?: boolean }).retryable).toBe(false);
      expect(notifyVideoFailed).not.toHaveBeenCalled();
    } finally {
      // Restore the default so later tests keep passing the quality gate
      // (clearAllMocks resets call state but not the implementation).
      vi.mocked(evaluateClip).mockReturnValue({ ok: true });
    }
  });

  it('rejects a clip when the black-frame probe itself FAILS (L40 — not silent 0%)', async () => {
    mockVideoUserOnly();
    // A corrupt/undecodable clip can probe OK (probeClip) yet fail blackdetect
    // mid-decode. The old code swallowed that rejection as 0% black, so
    // evaluateClip's black-frame branch was bypassed and the bad clip passed.
    // Now a probe FAILURE must reject the clip (a re-roll), never pass.
    const { blackFramePercent } = await import('../src/assemble');
    vi.mocked(blackFramePercent).mockRejectedValue(
      new Error('ffmpeg blackdetect: decode error past header'),
    );
    // evaluateClip is the default { ok: true } mock — so if the probe failure
    // were silently 0%, the clip would WRONGLY pass. It must not.
    try {
      const err = await processVideo('vid-1', { isFinalAttempt: false }).catch(
        (e) => e,
      );
      expect(err).toBeInstanceOf(Error);
      // Re-rolls exhausted because every clip's black-frame probe failed.
      expect((err as Error).message).toMatch(/re-rolls exceeded/i);
      expect((err as { retryable?: boolean }).retryable).toBe(false);
    } finally {
      vi.mocked(blackFramePercent).mockResolvedValue(0);
    }
  });

  it('fails the master when its black-frame probe FAILS (L40)', async () => {
    mockVideoRow({ status: 'queued' });
    // assemble + per-clip succeed (default mocks); only the MASTER black-frame
    // probe (on /tmp/master.mp4) rejects. The master must fail the gate, not
    // pass as 0% black. Reject by path so it's order-independent of clip count.
    const { blackFramePercent } = await import('../src/assemble');
    vi.mocked(blackFramePercent).mockImplementation(async (path: string) => {
      if (path === '/tmp/master.mp4') {
        throw new Error('ffmpeg blackdetect: master decode error');
      }
      return 0;
    });
    try {
      const err = await processVideo('vid-1', { isFinalAttempt: false }).catch(
        (e) => e,
      );
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toMatch(/master.*(quality gate|black)/i);
      expect((err as { retryable?: boolean }).retryable).toBe(false);
    } finally {
      vi.mocked(blackFramePercent).mockReset();
      vi.mocked(blackFramePercent).mockResolvedValue(0);
    }
  });

  it('marks post-clip failures non-retryable and leaves notification to the worker', async () => {
    // video + user + agentProfile (closing step runs before assemble).
    mockVideoRow({ status: 'queued' });
    vi.mocked(assemble).mockRejectedValueOnce(
      new Error(
        'ffmpeg exited with code 1: Error initializing complex filters',
      ),
    );

    const err = await processVideo('vid-1', { isFinalAttempt: false }).catch(
      (e) => e,
    );

    expect(err).toBeInstanceOf(Error);
    // Clips were already generated/billed → retrying just re-bills them.
    expect((err as { retryable?: boolean }).retryable).toBe(false);
    expect(notifyVideoFailed).not.toHaveBeenCalled();
  });

  it('fails the job non-retryably when the assembled master fails the quality gate', async () => {
    mockVideoRow({ status: 'queued' });
    // assemble succeeds (default mock) but the master probes as broken.
    vi.mocked(evaluateMaster).mockReturnValueOnce({
      ok: false,
      reason: 'master duration 0s below minimum 1s',
    });

    const err = await processVideo('vid-1', { isFinalAttempt: false }).catch(
      (e) => e,
    );

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/master failed quality gate/i);
    // Clips were already billed → non-retryable (refund, don't re-bill).
    expect((err as { retryable?: boolean }).retryable).toBe(false);
    expect(notifyVideoFailed).not.toHaveBeenCalled();
  });

  it('soft-fails 9:16 / 1:1 / unbranded derivatives that fail the quality gate (M3-video)', async () => {
    // Master 16:9 hard-fails the job; paid derivatives must soft-fail.
    //
    // Unbranded is optional on persistVideoOutputs — a gate failure omits the
    // path so it never uploads (WhatsApp-cut style missing-derivative).
    //
    // Portrait 9:16 / square 1:1 paths are still REQUIRED by persistVideoOutputs
    // (owned outside this workstream), so the soft gate cannot skip the upload.
    // Sequence under test: always hand original paths into persist → after ready,
    // null outputPortraitR2Key / r2Key9x16 / r2Key1x1 and best-effort deleteObject
    // on the keys just written. There is a crash window between ready and the
    // null patch where a broken derivative key is briefly live.
    mockVideoRow({ status: 'queued' });
    vi.mocked(assemble).mockResolvedValueOnce({
      master16x9Path: '/tmp/master.mp4',
      portrait9x16Path: '/tmp/portrait.mp4',
      square1x1Path: '/tmp/square.mp4',
      master16x9UnbrandedPath: '/tmp/unbranded.mp4',
    });

    // Call order: master 16:9 (ok) → 9:16 (fail) → 1:1 (fail) → unbranded (fail).
    vi.mocked(evaluateMaster)
      .mockReturnValueOnce({ ok: true })
      .mockReturnValueOnce({
        ok: false,
        reason: 'master resolution 640x1136 below minimum 720x1280 (9:16)',
      })
      .mockReturnValueOnce({
        ok: false,
        reason: 'master resolution 720x720 below minimum 1080x1080 (1:1)',
      })
      .mockReturnValueOnce({
        ok: false,
        reason: 'master black frames 90% > 50%',
      });

    await processVideo('vid-1', { isFinalAttempt: false });

    // evaluateMaster must have been asked about every derivative aspect, not
    // just the 16:9 master.
    expect(evaluateMaster).toHaveBeenCalled();
    const aspects = vi
      .mocked(evaluateMaster)
      .mock.calls.map((c) => c[1] ?? '16:9');
    expect(aspects).toEqual(
      expect.arrayContaining(['16:9', '9:16', '1:1']),
    );

    expect(mockPersistVideoOutputs).toHaveBeenCalled();
    const persistArg = mockPersistVideoOutputs.mock.calls[0]![0] as {
      files: {
        master16x9Path: string;
        portrait9x16Path?: string | null;
        square1x1Path?: string | null;
        master16x9UnbrandedPath?: string;
      };
    };
    expect(persistArg.files.master16x9Path).toBe('/tmp/master.mp4');
    // Unbranded: optional path → omit on gate failure (never uploaded).
    expect(persistArg.files.master16x9UnbrandedPath).toBeUndefined();
    // Portrait/square: still required by persistence → original paths uploaded,
    // then remediating null + delete below.
    expect(persistArg.files.portrait9x16Path).toBe('/tmp/portrait.mp4');
    expect(persistArg.files.square1x1Path).toBe('/tmp/square.mp4');

    // Job still completed (ready) — soft-fail, not hard-fail.
    expect(mockDbSet).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'ready' }),
    );

    // Post-persist remediation: rejected portrait/square columns must be nulled
    // so the UI hides the download buttons (keys must not stay live).
    expect(mockDbSet).toHaveBeenCalledWith(
      expect.objectContaining({
        outputPortraitR2Key: null,
        r2Key9x16: null,
        r2Key1x1: null,
      }),
    );

    // Best-effort R2 cleanup of the objects just written by persist.
    // Keys match mockPersistVideoOutputs' return value (portraitKey/key9x16/key1x1).
    expect(deleteObject).toHaveBeenCalledWith('videos/vid-1/portrait.mp4');
    expect(deleteObject).toHaveBeenCalledWith('videos/vid-1/9x16.mp4');
    expect(deleteObject).toHaveBeenCalledWith('videos/vid-1/1x1.mp4');
  });

  it('fails a legacy non-upload (url) video permanently — no retry-burn', async () => {
    // A pre-upload-only-pipeline 'url' row can never succeed; it must fail fast
    // and non-retryably (refund + email now), not burn every BullMQ attempt.
    // The guard throws after the video + user lookups (before the agentProfile
    // lookup / ingest), so queue EXACTLY those two — mockVideoRow's 3rd queued
    // value would otherwise go undrained and bleed into the next test.
    mockWhere
      .mockResolvedValueOnce([
        {
          id: 'vid-1',
          userId: 'user-1',
          status: 'queued',
          inputType: 'url',
          sourcePhotos: null,
          listingMeta: null,
          vibe: 'cinematic',
          voiceover: false,
          musicTrackId: null,
        },
      ])
      .mockResolvedValueOnce([
        { id: 'user-1', email: 'test@example.com', brandName: null },
      ]);

    const err = await processVideo('vid-1', { isFinalAttempt: false }).catch(
      (e) => e,
    );

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/upload-only/i);
    expect((err as { retryable?: boolean }).retryable).toBe(false);
    expect(notifyVideoFailed).not.toHaveBeenCalled();
  });
});

describe('processVideo — fenced R2/key persistence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('finishes provider work before fenced R2/key persistence', async () => {
    mockVideoRow({ status: 'queued', orgId: null });

    await processVideo('vid-1');

    expect(mockPersistVideoOutputs).toHaveBeenCalledWith({
      videoId: 'vid-1',
      expectedAttemptToken: undefined,
      expectedOrgId: null,
      cleanupUserIdSnapshot: 'user-1',
      files: {
        master16x9Path: '/tmp/master.mp4',
        portrait9x16Path: '/tmp/portrait.mp4',
        square1x1Path: '/tmp/square.mp4',
        whatsappPath: '/tmp/whatsapp.mp4',
        whatsappBytes: 1_000_000,
        whatsappSeconds: 25,
        master16x9UnbrandedPath: undefined,
      },
      streamable: null,
    });
  });
});

describe('processVideo — H1: ready-email failure must not corrupt a finished video', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUploadToStreamable.mockResolvedValue({
      shortcode: 'abc123',
      url: 'https://streamable.com/abc123',
    });
  });

  it('keeps the video ready and does not refund when the ready-email send throws', async () => {
    // Arrange: normal successful render path (video+user+agentProfile lookups)
    mockVideoRow({ status: 'queued' });
    // Make the ready-email throw a transient error
    (notifyVideoReady as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('resend 429'),
    );

    // processVideo must resolve (not throw) — the video is already committed ready
    await expect(processVideo('vid-1')).resolves.toBeUndefined();

    // db.update().set() must have been called with status: 'ready' (the commit)
    const statuses = mockDbSet.mock.calls
      .map((c: unknown[]) => (c[0] as Record<string, unknown>)?.status)
      .filter(Boolean);
    expect(statuses).toContain('ready');
    // Must NOT have flipped to failed — the outer catch must NOT have run
    expect(statuses).not.toContain('failed');
    // notifyVideoFailed must never have been called (no false failure email)
    expect(notifyVideoFailed).not.toHaveBeenCalled();
  });
});

describe('processVideo — default $0 slideshow engine skips AI disclosure', () => {
  it('passes generative:false to assemble and skips recordMediaAiDisclosure when VIDEO_ENGINE=slideshow', async () => {
    const prevEngine = process.env.VIDEO_ENGINE;
    process.env.VIDEO_ENGINE = 'slideshow';
    const kb = await import('../src/ken-burns');
    const kbSpy = vi
      .spyOn(kb, 'renderKenBurnsClip')
      .mockImplementation(async (opts) => ({
        localPath: `/tmp/kb-clip-${(opts.aspect ?? '16:9').replace(':', 'x')}.mp4`,
        motion: 'zoom_in',
        durationSeconds: 5,
        aspect: opts.aspect ?? '16:9',
      }));
    const dbMod = await import('@reeltor/db');
    const waCutMod = await import('../src/whatsapp-cut');
    vi.mocked(dbMod.recordMediaAiDisclosure).mockClear();
    vi.mocked(assemble).mockClear();
    vi.mocked(waCutMod.renderWhatsAppCut).mockClear();

    try {
      mockVideoRow({ status: 'queued' });
      vi.mocked(ingest).mockResolvedValueOnce({
        photos: ['photos/1.jpg'],
        listingMeta: { address: '123 Maple St', price: 'USD 250,000' },
      });
      await processVideo('vid-1');
      // Renders native 16:9, 9:16, and 1:1 Ken-Burns clips (3 calls for 1 photo).
      expect(kbSpy).toHaveBeenCalledTimes(3);
      expect(kbSpy.mock.calls.map((c) => c[0]?.aspect)).toEqual([
        '16:9',
        '9:16',
        '1:1',
      ]);
      expect(assemble).toHaveBeenCalledWith(
        expect.objectContaining({
          generative: false,
          clipPaths: ['/tmp/kb-clip-16x9.mp4'],
          clipPathsByAspect: {
            '9:16': ['/tmp/kb-clip-9x16.mp4'],
            '1:1': ['/tmp/kb-clip-1x1.mp4'],
          },
        }),
      );
      expect(waCutMod.renderWhatsAppCut).toHaveBeenCalledWith(
        '/tmp/master.mp4',
        '/tmp/whatsapp.mp4',
        { generative: false },
      );
      expect(dbMod.recordMediaAiDisclosure).not.toHaveBeenCalled();
    } finally {
      kbSpy.mockRestore();
      if (prevEngine === undefined) delete process.env.VIDEO_ENGINE;
      else process.env.VIDEO_ENGINE = prevEngine;
    }
  });
});

describe('processVideo — optional narration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('still delivers the video when the TTS provider fails', async () => {
    const { generateVoiceover } = await import('../src/voiceover');
    const { assemble } = await import('../src/assemble');
    vi.mocked(generateVoiceover).mockRejectedValueOnce(new Error('elevenlabs 503'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockVideoRow({ voiceover: true });

    await expect(processVideo('vid-1')).resolves.toBeUndefined();

    expect(vi.mocked(assemble).mock.calls[0]![0].voiceoverMp3).toBeUndefined();
    expect(mockPersistVideoOutputs).toHaveBeenCalled();
    error.mockRestore();
  });
});

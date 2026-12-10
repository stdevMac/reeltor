import { beforeEach, describe, expect, it, vi } from 'vitest';

const ensureUserMock = vi.hoisted(() => vi.fn());
const assertNotViewerMock = vi.hoisted(() => vi.fn());
const checkRateLimitMock = vi.hoisted(() => vi.fn());
const getAppAccessMock = vi.hoisted(() => vi.fn());
const getObjectBufferMock = vi.hoisted(() => vi.fn());
const dbUpdateMock = vi.hoisted(() => vi.fn());
const acquireWorkspaceMutationLeaseMock = vi.hoisted(() => vi.fn());
const beginProviderMutationMock = vi.hoisted(() => vi.fn());
const finalizeWorkspaceMutationMock = vi.hoisted(() => vi.fn());
const abortWorkspaceMutationLeaseMock = vi.hoisted(() => vi.fn());
const abortKnownProviderFailureMock = vi.hoisted(() => vi.fn());
const markProviderOutcomeUnknownMock = vi.hoisted(() => vi.fn());
const consumeWorkspaceUploadIntentMock = vi.hoisted(() => vi.fn());
const reserveWorkspaceUploadIntentMock = vi.hoisted(() => vi.fn());
const markWorkspaceUploadIntentProviderInFlightMock = vi.hoisted(() => vi.fn());
const releaseWorkspaceUploadIntentReservationMock = vi.hoisted(() => vi.fn());
const enqueueMediaKeyCleanupMock = vi.hoisted(() => vi.fn());
const ViewerReadOnlyError = vi.hoisted(
  () => class ViewerReadOnlyError extends Error {},
);

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: (...args: unknown[]) => ensureUserMock(...args),
  UnauthenticatedError: class UnauthenticatedError extends Error {},
}));
vi.mock('@/lib/org-context', () => ({
  assertNotViewer: (...args: unknown[]) => assertNotViewerMock(...args),
  ViewerReadOnlyError,
  ForbiddenError: class ForbiddenError extends Error {},
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
}));
vi.mock('@/lib/team-access', () => ({
  getAppAccess: (...args: unknown[]) => getAppAccessMock(...args),
}));
vi.mock('@reeltor/storage-notify/r2', () => ({
  getObjectBuffer: (...args: unknown[]) => getObjectBufferMock(...args),
}));
vi.mock('@/lib/media-cleanup', () => ({
  enqueueMediaKeyCleanup: (...args: unknown[]) =>
    enqueueMediaKeyCleanupMock(...args),
}));
vi.mock('@reeltor/db', () => ({
  agentProfile: {
    userId: 'agentProfile.userId',
    voiceSampleR2Key: 'agentProfile.voiceSampleR2Key',
  },
  db: { update: (...args: unknown[]) => dbUpdateMock(...args) },
  acquireWorkspaceMutationLease: (...args: unknown[]) =>
    acquireWorkspaceMutationLeaseMock(...args),
  beginProviderMutation: (...args: unknown[]) => beginProviderMutationMock(...args),
  finalizeWorkspaceMutation: (...args: unknown[]) =>
    finalizeWorkspaceMutationMock(...args),
  abortWorkspaceMutationLease: (...args: unknown[]) =>
    abortWorkspaceMutationLeaseMock(...args),
  abortKnownProviderFailure: (...args: unknown[]) =>
    abortKnownProviderFailureMock(...args),
  markProviderOutcomeUnknown: (...args: unknown[]) =>
    markProviderOutcomeUnknownMock(...args),
  consumeWorkspaceUploadIntent: (...args: unknown[]) =>
    consumeWorkspaceUploadIntentMock(...args),
  reserveWorkspaceUploadIntent: (...args: unknown[]) =>
    reserveWorkspaceUploadIntentMock(...args),
  markWorkspaceUploadIntentProviderInFlight: (...args: unknown[]) =>
    markWorkspaceUploadIntentProviderInFlightMock(...args),
  releaseWorkspaceUploadIntentReservation: (...args: unknown[]) =>
    releaseWorkspaceUploadIntentReservationMock(...args),
  WorkspaceMutationViewerError: class WorkspaceMutationViewerError extends Error {},
  WorkspaceMutationInProgressError: class WorkspaceMutationInProgressError extends Error {},
  WorkspaceMutationLeaseLostError: class WorkspaceMutationLeaseLostError extends Error {},
  CapReachedError: class CapReachedError extends Error {},
  OrgError: class OrgError extends Error {},
  InvitationError: class InvitationError extends Error {},
  users: { email: 'users.email', id: 'users.id' },
}));
vi.mock('drizzle-orm', () => ({ eq: vi.fn(() => 'eq-clause'), like: vi.fn(() => 'like-clause') }));

import { POST } from './route';

function request(): Request {
  return new Request('http://x/api/voice-sample/process', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      key: 'voice-samples/u1/sample.m4a',
      contentType: 'audio/mp4',
      intentToken: '11111111-1111-4111-8111-111111111111',
    }),
  });
}

describe('POST /api/voice-sample/process — Viewer authority', () => {
  beforeEach(() => {
    process.env.ENABLE_VOICE_TONE = '1';
    process.env.VOICE_TONE_STUB = '1';
    ensureUserMock.mockReset().mockResolvedValue({ id: 'u1' });
    assertNotViewerMock.mockReset().mockResolvedValue({ user: { id: 'u1' }, org: null });
    checkRateLimitMock.mockReset().mockResolvedValue({ allowed: true, retryAfter: 0 });
    getAppAccessMock.mockReset().mockResolvedValue({ hasAccess: true });
    getObjectBufferMock.mockReset().mockResolvedValue(Buffer.from('voice'));
    dbUpdateMock.mockReset().mockReturnValue({
      set: () => ({ where: () => Promise.resolve() }),
    });
    const lease = {
      userId: 'u1',
      leaseToken: 'lease-1',
      authorityEpoch: 0n,
      operationKey: 'voice:11111111-1111-4111-8111-111111111111',
      kind: 'gemini_voice_summary',
      scope: { kind: 'personal', userId: 'u1' },
    };
    acquireWorkspaceMutationLeaseMock.mockReset().mockResolvedValue(lease);
    beginProviderMutationMock.mockReset().mockResolvedValue(undefined);
    abortWorkspaceMutationLeaseMock.mockReset().mockResolvedValue(undefined);
    abortKnownProviderFailureMock.mockReset().mockResolvedValue(undefined);
    markProviderOutcomeUnknownMock.mockReset().mockResolvedValue(undefined);
    consumeWorkspaceUploadIntentMock.mockReset().mockResolvedValue({ ok: true, intent: {} });
    reserveWorkspaceUploadIntentMock.mockReset().mockResolvedValue({
      ok: true,
      reservationToken: 'upload-reservation-1',
      expectedBytes: 5,
      intent: {},
    });
    markWorkspaceUploadIntentProviderInFlightMock.mockReset().mockResolvedValue({ ok: true });
    releaseWorkspaceUploadIntentReservationMock.mockReset().mockResolvedValue(undefined);
    enqueueMediaKeyCleanupMock.mockReset().mockResolvedValue(undefined);
    finalizeWorkspaceMutationMock.mockReset().mockImplementation(
      async (_lease: unknown, callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          select: () => ({
            from: () => ({
              where: () => ({
                for: () => ({
                  limit: () => Promise.resolve([
                    { voiceSampleR2Key: 'voice-samples/u1/old.m4a' },
                  ]),
                }),
              }),
            }),
          }),
          update: (...args: unknown[]) => dbUpdateMock(...args),
        }),
    );
  });

  it('denies a Viewer before rate limits, R2, Gemini, or database mutation', async () => {
    assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const res = await POST(request());

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'viewer_read_only' });
    expect(checkRateLimitMock).not.toHaveBeenCalled();
    expect(getAppAccessMock).not.toHaveBeenCalled();
    expect(getObjectBufferMock).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(dbUpdateMock).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('holds an authority lease through processing and consumes the upload in the profile write', async () => {
    const res = await POST(request());

    expect(res.status).toBe(200);
    expect(acquireWorkspaceMutationLeaseMock).toHaveBeenCalledWith('u1', {
      operationKey: 'voice:11111111-1111-4111-8111-111111111111',
      kind: 'gemini_voice_summary',
      reservedTtlMs: 30_000,
    });
    expect(finalizeWorkspaceMutationMock).toHaveBeenCalledTimes(1);
    expect(reserveWorkspaceUploadIntentMock).toHaveBeenCalledWith({
      userId: 'u1',
      intentToken: '11111111-1111-4111-8111-111111111111',
      purpose: 'voice',
      objectKey: 'voice-samples/u1/sample.m4a',
      declaredContentType: 'audio/mp4',
      reservationTtlMs: 90_000,
    });
    expect(reserveWorkspaceUploadIntentMock.mock.invocationCallOrder[0]).toBeLessThan(
      getObjectBufferMock.mock.invocationCallOrder[0]!,
    );
    expect(consumeWorkspaceUploadIntentMock).toHaveBeenCalledWith(
      expect.anything(),
      {
        userId: 'u1',
        intentToken: '11111111-1111-4111-8111-111111111111',
        purpose: 'voice',
        objectKey: 'voice-samples/u1/sample.m4a',
        observedContentType: 'audio/mp4',
        observedBytes: 5,
        reservationToken: 'upload-reservation-1',
      },
    );
    expect(dbUpdateMock).toHaveBeenCalled();
    expect(enqueueMediaKeyCleanupMock).toHaveBeenCalledWith(
      expect.anything(),
      'u1',
      ['voice-samples/u1/old.m4a'],
    );
  });

  it('rejects an invalid or replayed capability before any R2 egress or Gemini call', async () => {
    reserveWorkspaceUploadIntentMock.mockResolvedValueOnce({
      ok: false,
      reason: 'already_used',
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const res = await POST(request());

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: 'upload_intent_invalid',
      reason: 'already_used',
    });
    expect(getObjectBufferMock).not.toHaveBeenCalled();
    expect(beginProviderMutationMock).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(abortWorkspaceMutationLeaseMock).toHaveBeenCalledTimes(1);
    fetchSpy.mockRestore();
  });

  it('returns r2_fetch_failed without raw provider details on R2 failure', async () => {
    getObjectBufferMock.mockRejectedValueOnce(
      new Error('AccessDenied: secret-bucket-arn leaked'),
    );

    const res = await POST(request());
    const body = (await res.json()) as Record<string, unknown>;

    expect(res.status).toBe(502);
    expect(body).toEqual({ error: 'r2_fetch_failed' });
    expect(JSON.stringify(body)).not.toMatch(/AccessDenied|secret-bucket|arn/i);
    expect(body).not.toHaveProperty('details');
    expect(abortWorkspaceMutationLeaseMock).toHaveBeenCalled();
  });

  it('returns summarize_failed without raw Gemini details on provider failure', async () => {
    process.env.VOICE_TONE_STUB = '0';
    process.env.GOOGLE_AI_API_KEY = 'test-key';
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(
      new Error('Gemini 429 quota exceeded region=us-central1'),
    );

    const res = await POST(request());
    const body = (await res.json()) as Record<string, unknown>;

    expect(res.status).toBe(502);
    expect(body).toEqual({ error: 'summarize_failed' });
    expect(JSON.stringify(body)).not.toMatch(/429|quota|us-central1/i);
    expect(body).not.toHaveProperty('details');
    fetchSpy.mockRestore();
  });

  it('promotes the lease before the real Gemini request', async () => {
    process.env.VOICE_TONE_STUB = '0';
    process.env.GOOGLE_AI_API_KEY = 'test-key';
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'Warm and measured.' }] } }],
      }), { status: 200 }),
    );

    const res = await POST(request());

    expect(res.status).toBe(200);
    expect(beginProviderMutationMock).toHaveBeenCalledWith(
      expect.objectContaining({ leaseToken: 'lease-1' }),
      { providerTtlMs: 45_000 },
    );
    expect(markWorkspaceUploadIntentProviderInFlightMock).toHaveBeenCalledWith({
      userId: 'u1',
      intentToken: '11111111-1111-4111-8111-111111111111',
      reservationToken: 'upload-reservation-1',
      observedContentType: 'audio/mp4',
      observedBytes: 5,
    });
    expect(markWorkspaceUploadIntentProviderInFlightMock.mock.invocationCallOrder[0]).toBeLessThan(
      fetchSpy.mock.invocationCallOrder[0]!,
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(beginProviderMutationMock.mock.invocationCallOrder[0]).toBeLessThan(
      fetchSpy.mock.invocationCallOrder[0]!,
    );
    expect(finalizeWorkspaceMutationMock).toHaveBeenCalledTimes(1);
    expect(abortKnownProviderFailureMock).not.toHaveBeenCalled();
  });

  it('marks an ambiguous Gemini response loss for reconciliation without consuming or writing', async () => {
    process.env.VOICE_TONE_STUB = '0';
    process.env.GOOGLE_AI_API_KEY = 'test-key';
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('fetch failed'));

    const res = await POST(request());

    expect(res.status).toBe(502);
    expect(beginProviderMutationMock).toHaveBeenCalledTimes(1);
    expect(markProviderOutcomeUnknownMock).toHaveBeenCalledWith(
      expect.objectContaining({ leaseToken: 'lease-1' }),
    );
    expect(releaseWorkspaceUploadIntentReservationMock).not.toHaveBeenCalled();
    expect(abortKnownProviderFailureMock).not.toHaveBeenCalled();
    expect(finalizeWorkspaceMutationMock).not.toHaveBeenCalled();
    expect(consumeWorkspaceUploadIntentMock).not.toHaveBeenCalled();
    expect(dbUpdateMock).not.toHaveBeenCalled();
  });

  it('clears the lease on a deterministic Gemini rejection without persisting', async () => {
    process.env.VOICE_TONE_STUB = '0';
    process.env.GOOGLE_AI_API_KEY = 'test-key';
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('invalid audio', { status: 400 }),
    );

    const res = await POST(request());

    expect(res.status).toBe(502);
    expect(abortKnownProviderFailureMock).toHaveBeenCalledWith(
      expect.objectContaining({ leaseToken: 'lease-1' }),
    );
    expect(releaseWorkspaceUploadIntentReservationMock).toHaveBeenCalledWith({
      userId: 'u1',
      intentToken: '11111111-1111-4111-8111-111111111111',
      reservationToken: 'upload-reservation-1',
    });
    expect(markProviderOutcomeUnknownMock).not.toHaveBeenCalled();
    expect(finalizeWorkspaceMutationMock).not.toHaveBeenCalled();
    expect(consumeWorkspaceUploadIntentMock).not.toHaveBeenCalled();
    expect(dbUpdateMock).not.toHaveBeenCalled();
  });
});

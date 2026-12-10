import { NextResponse } from 'next/server';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import {
  abortKnownProviderFailure,
  abortWorkspaceMutationLease,
  acquireWorkspaceMutationLease,
  agentProfile,
  beginProviderMutation,
  consumeWorkspaceUploadIntent,
  finalizeWorkspaceMutation,
  markWorkspaceUploadIntentProviderInFlight,
  markProviderOutcomeUnknown,
  releaseWorkspaceUploadIntentReservation,
  reserveWorkspaceUploadIntent,
  WorkspaceMutationInProgressError,
  WorkspaceMutationLeaseLostError,
  WorkspaceMutationViewerError,
} from '@reeltor/db';
import { getObjectBuffer } from '@reeltor/storage-notify/r2';
import { withAuth } from '@/lib/api';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { checkRateLimit } from '@/lib/rate-limit';
import { enqueueMediaKeyCleanup } from '@/lib/media-cleanup';
import {
  ALLOWED_VOICE_SAMPLE_CONTENT_TYPES,
  MAX_VOICE_SAMPLE_BYTES,
  VOICE_SAMPLE_MAX_SUMMARY_WORDS,
  clampWords,
} from '@/lib/voice-sample';

export const runtime = 'nodejs';

// Voice-sample processing burns a paid Gemini transcription/summarization call
// plus R2 egress. The flag gates the feature off in prod today, but mirror the
// other paid-AI routes (e.g. touchup) so the guards are already in place when
// the flag flips: a low per-user rate limit + the strictly-pay-to-use
// subscription gate. 5/minute is far above any legitimate UX (an agent records
// one short sample, occasionally re-runs) yet caps a loop.
const RL_LIMIT = 5;
const RL_WINDOW_S = 60;

// Track 6 — process an uploaded voice sample.
//
// Flow:
//   1. The browser PUT a sample to R2 (presigned via /api/voice-sample/upload-url).
//   2. It POSTs here with the key + contentType.
//   3. We pull the file from R2 (re-checking size), transcribe + summarize via
//      Gemini, and persist the result to agent_profile.tone_summary.
//   4. The voice sample R2 key is also recorded so future re-runs can pick it
//      up without forcing a fresh upload. We never play the sample back to
//      buyers — it is only used to extract style.
//
// Feature flag:
//   ENABLE_VOICE_TONE=1 must be set or the route returns 503. Transcription
//   is a paid API and stays gated until the feature is launched.
//
// Test/dev escape hatch:
//   VOICE_TONE_STUB=1 short-circuits the Gemini call and uses a deterministic
//   stub. Useful for smoke runs without real Gemini credits and for local
//   development without GOOGLE_AI_API_KEY. Always paired with
//   ENABLE_VOICE_TONE=1.

const STUB_TONE_SUMMARY =
  'Warm, direct, no real-estate jargon. Mirrors the agent\'s preferred phrasing: short greetings, concrete next steps, and a soft close. Uses signature phrases like "let me take a look" and "talk soon". Pacing is unhurried but decisive; never pushy. (stubbed — VOICE_TONE_STUB=1)';

const Body = z.object({
  key: z.string().min(1).max(500),
  contentType: z.string().min(1).max(120),
  intentToken: z.string().uuid(),
});

class GeminiVoiceRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GeminiVoiceRejectedError';
  }
}

function isFlagOn(name: string): boolean {
  const v = process.env[name];
  return v === '1' || v === 'true';
}

async function summarizeWithGemini(
  audio: Buffer,
  contentType: string,
): Promise<string> {
  const apiKey = process.env.GOOGLE_AI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GOOGLE_AI_API_KEY is not configured; cannot transcribe + summarize voice sample',
    );
  }

  // Gemini accepts inline audio via base64 in the same generateContent
  // endpoint as text. We ask the model to produce a ≤120-word style summary
  // describing tone, pacing, and signature phrases — NOT the verbatim
  // transcript. We do not need the transcript for downstream use.
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent`;
  const prompt = [
    'You are profiling a real-estate agent\'s speaking voice for a WhatsApp assistant.',
    'Listen to the attached short voice sample and produce a STYLE summary,',
    'NOT a verbatim transcript.',
    '',
    'Cover:',
    '  • overall tone (warm/formal/playful/etc.)',
    '  • pacing (fast/slow/measured)',
    '  • signature phrases or filler words you actually hear',
    '  • any quirks (clipped sentences, soft closes, etc.)',
    '',
    'Hard rules:',
    '  • plain text, no JSON, no markdown',
    `  • absolute maximum ${VOICE_SAMPLE_MAX_SUMMARY_WORDS} words`,
    '  • no PII (names, phone numbers, addresses) — describe style only',
  ].join('\n');

  const body = {
    contents: [
      {
        role: 'user',
        parts: [
          { text: prompt },
          {
            inlineData: {
              mimeType: contentType,
              data: audio.toString('base64'),
            },
          },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.3,
      responseMimeType: 'text/plain',
    },
  };

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new GeminiVoiceRejectedError(
      `Gemini transcription failed (${res.status}): ${text}`,
    );
  }

  const json = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const raw = json.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
  return clampWords(raw, VOICE_SAMPLE_MAX_SUMMARY_WORDS);
}

export const POST = withAuth(async (user, req) => {
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    throw err;
  }

  if (!isFlagOn('ENABLE_VOICE_TONE')) {
    return NextResponse.json(
      {
        error: 'feature_disabled',
        hint: 'Set ENABLE_VOICE_TONE=1 to enable voice-sample processing.',
      },
      { status: 503 },
    );
  }

  // Rate-limit + subscription gate BEFORE any paid Gemini call or R2 egress,
  // mirroring the other paid-AI routes (touchup). 429/402 shapes match
  // touchup/route.ts exactly.
  const rl = await checkRateLimit(`voice-process:${user.id}`, RL_LIMIT, RL_WINDOW_S);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', retryAfter: rl.retryAfter },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
    );
  }

  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(await req.json());
  } catch (err) {
    return NextResponse.json(
      { error: 'invalid body', details: String(err) },
      { status: 400 },
    );
  }

  // Re-validate contentType against the same allow-list the upload-url presigner
  // enforces. The client sends contentType independently of the presign, so an
  // unsupported type must be rejected HERE too — before any R2 egress or the
  // paid Gemini call feeds it to inlineData.mimeType.
  if (!ALLOWED_VOICE_SAMPLE_CONTENT_TYPES.has(body.contentType)) {
    return NextResponse.json(
      {
        error: 'unsupported_content_type',
        allowed: Array.from(ALLOWED_VOICE_SAMPLE_CONTENT_TYPES),
      },
      { status: 415 },
    );
  }

  // Tenant-scope: only allow processing keys that live in this user's
  // namespace. Prevents an authenticated user from triggering Gemini against
  // another user's sample.
  const expectedPrefix = `voice-samples/${user.id}/`;
  if (!body.key.startsWith(expectedPrefix)) {
    return NextResponse.json(
      { error: 'forbidden', hint: 'key is not in your namespace' },
      { status: 403 },
    );
  }

  let lease: Awaited<ReturnType<typeof acquireWorkspaceMutationLease>>;
  try {
    lease = await acquireWorkspaceMutationLease(user.id, {
      operationKey: `voice:${body.intentToken}`,
      kind: 'gemini_voice_summary',
      reservedTtlMs: 30_000,
    });
  } catch (err) {
    if (err instanceof WorkspaceMutationViewerError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    if (err instanceof WorkspaceMutationInProgressError) {
      return NextResponse.json(
        { error: 'workspace_mutation_in_progress' },
        { status: 409 },
      );
    }
    throw err;
  }

  const uploadReservation = await reserveWorkspaceUploadIntent({
    userId: user.id,
    intentToken: body.intentToken,
    purpose: 'voice',
    objectKey: body.key,
    declaredContentType: body.contentType,
    reservationTtlMs: 90_000,
  });
  if (!uploadReservation.ok) {
    await abortWorkspaceMutationLease(lease).catch(() => undefined);
    return NextResponse.json(
      { error: 'upload_intent_invalid', reason: uploadReservation.reason },
      { status: 409 },
    );
  }
  const reservationIdentity = {
    userId: user.id,
    intentToken: body.intentToken,
    reservationToken: uploadReservation.reservationToken,
  };

  // Pull the sample.
  let audio: Buffer;
  try {
    audio = await getObjectBuffer(body.key);
  } catch (err) {
    await releaseWorkspaceUploadIntentReservation(reservationIdentity).catch(
      () => undefined,
    );
    await abortWorkspaceMutationLease(lease).catch(() => undefined);
    // Do not echo provider/R2 diagnostics to the client (audit F-019).
    // eslint-disable-next-line no-console
    console.error('[voice-sample/process] r2_fetch_failed', {
      userId: user.id,
      err: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json({ error: 'r2_fetch_failed' }, { status: 502 });
  }

  if (audio.byteLength > MAX_VOICE_SAMPLE_BYTES) {
    await releaseWorkspaceUploadIntentReservation(reservationIdentity).catch(
      () => undefined,
    );
    await abortWorkspaceMutationLease(lease).catch(() => undefined);
    return NextResponse.json(
      {
        error: 'file_too_large',
        maxBytes: MAX_VOICE_SAMPLE_BYTES,
        gotBytes: audio.byteLength,
      },
      { status: 413 },
    );
  }

  // Transcribe + summarize.
  let toneSummary: string;
  if (isFlagOn('VOICE_TONE_STUB')) {
    toneSummary = STUB_TONE_SUMMARY;
  } else {
    try {
      await beginProviderMutation(lease, { providerTtlMs: 45_000 });
    } catch (err) {
      await releaseWorkspaceUploadIntentReservation(reservationIdentity).catch(
        () => undefined,
      );
      await abortWorkspaceMutationLease(lease).catch(() => undefined);
      // eslint-disable-next-line no-console
      console.error('[voice-sample/process] summarize_failed (lease)', {
        userId: user.id,
        err: err instanceof Error ? err.message : String(err),
      });
      return NextResponse.json({ error: 'summarize_failed' }, { status: 502 });
    }

    const providerMarked = await markWorkspaceUploadIntentProviderInFlight({
      ...reservationIdentity,
      observedContentType: body.contentType,
      observedBytes: audio.byteLength,
    });
    if (!providerMarked.ok) {
      await abortKnownProviderFailure(lease).catch(() => undefined);
      return NextResponse.json(
        { error: 'upload_intent_invalid', reason: providerMarked.reason },
        { status: 409 },
      );
    }

    try {
      toneSummary = await summarizeWithGemini(audio, body.contentType);
    } catch (err) {
      if (err instanceof GeminiVoiceRejectedError) {
        await releaseWorkspaceUploadIntentReservation(reservationIdentity).catch(
          () => undefined,
        );
        await abortKnownProviderFailure(lease).catch(() => undefined);
      } else {
        await markProviderOutcomeUnknown(lease).catch(() => undefined);
      }
      // Stable code only — raw Gemini/provider text stays server-side.
      // eslint-disable-next-line no-console
      console.error('[voice-sample/process] summarize_failed', {
        userId: user.id,
        rejected: err instanceof GeminiVoiceRejectedError,
        err: err instanceof Error ? err.message : String(err),
      });
      return NextResponse.json({ error: 'summarize_failed' }, { status: 502 });
    }
  }

  toneSummary = toneSummary.trim();
  if (!toneSummary) {
    await releaseWorkspaceUploadIntentReservation(reservationIdentity).catch(
      () => undefined,
    );
    if (isFlagOn('VOICE_TONE_STUB')) {
      await abortWorkspaceMutationLease(lease).catch(() => undefined);
    } else {
      await abortKnownProviderFailure(lease).catch(() => undefined);
    }
    return NextResponse.json(
      { error: 'empty_summary', hint: 'transcription produced no usable text' },
      { status: 502 },
    );
  }

  // Persist. The most recent processed key is recorded so the agent can
  // re-run summarization later without uploading again.
  let persisted:
    | { ok: true }
    | { ok: false; reason: string };
  try {
    persisted = await finalizeWorkspaceMutation(lease, async (tx) => {
      const consumed = await consumeWorkspaceUploadIntent(tx, {
        userId: user.id,
        intentToken: body.intentToken,
        reservationToken: uploadReservation.reservationToken,
        purpose: 'voice',
        objectKey: body.key,
        observedContentType: body.contentType,
        observedBytes: audio.byteLength,
      });
      if (!consumed.ok) return { ok: false as const, reason: consumed.reason };
      const [previous] = await tx
        .select({ voiceSampleR2Key: agentProfile.voiceSampleR2Key })
        .from(agentProfile)
        .where(eq(agentProfile.userId, user.id))
        .for('update')
        .limit(1);
      await tx
        .update(agentProfile)
        .set({
          toneSummary,
          voiceSampleR2Key: body.key,
          updatedAt: new Date(),
        })
        .where(eq(agentProfile.userId, user.id));
      if (
        previous?.voiceSampleR2Key &&
        previous.voiceSampleR2Key !== body.key
      ) {
        await enqueueMediaKeyCleanup(
          tx,
          user.id,
          [previous.voiceSampleR2Key],
        );
      }
      return { ok: true as const };
    });
  } catch (err) {
    if (err instanceof WorkspaceMutationLeaseLostError) {
      return NextResponse.json({ error: 'authority_changed' }, { status: 409 });
    }
    throw err;
  }
  if (!persisted.ok) {
    return NextResponse.json(
      { error: 'upload_intent_invalid', reason: persisted.reason },
      { status: 409 },
    );
  }

  return NextResponse.json({
    ok: true,
    toneSummary,
    stub: isFlagOn('VOICE_TONE_STUB'),
  });
});

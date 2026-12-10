import { NextResponse } from 'next/server';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import {
  issueWorkspaceUploadIntent,
  WorkspaceMutationInProgressError,
  WorkspaceUploadViewerError,
} from '@reeltor/db';
import { presignUpload } from '@reeltor/storage-notify/r2';
import { ensureUser, UnauthenticatedError } from '@/lib/ensure-user';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { checkRateLimit } from '@/lib/rate-limit';
import {
  ALLOWED_VOICE_SAMPLE_CONTENT_TYPES,
  ALLOWED_VOICE_SAMPLE_EXTENSIONS,
  MAX_VOICE_SAMPLE_BYTES,
  hasAllowedVoiceSampleExtension,
} from '@/lib/voice-sample';

export const runtime = 'nodejs';

// Track 6 — voice sample upload presign.
//
// Constraints (mirrored on the UI; enforced again here so a hand-crafted
// request can't bypass the limits):
//   - size ≤ 10 MB
//   - mime ∈ ALLOWED_VOICE_SAMPLE_CONTENT_TYPES
//   - extension ∈ { .m4a, .mp3, .wav }
//
// The presigned URL itself does NOT enforce the Content-Length cap (S3/R2
// presign signs the upload, not the body size), but we sign the precise
// Content-Type the client declared, so a swapped MIME breaks the signature.
// The follow-up /process route re-checks size when it pulls the object from
// R2 and refuses to transcribe anything larger than MAX_VOICE_SAMPLE_BYTES.

const Body = z.object({
  filename: z.string().min(1).max(200),
  contentType: z.string().min(1),
  sizeBytes: z.number().int().nonnegative(),
});

// Voice samples are uploaded a few times per agent — never on a tight loop.
// 10/hour is generous and still catches misuse.
const RL_LIMIT = 10;
const RL_WINDOW_S = 60 * 60;

export async function POST(req: Request) {
  // L2: an anonymous request must read 401, not a generic 500. (These paths are
  // edge-protected in prod, but the handler should fail-closed correctly too.)
  let user;
  try {
    user = await ensureUser();
  } catch (err) {
    if (err instanceof UnauthenticatedError) {
      return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
    }
    throw err;
  }
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    throw err;
  }
  const rl = await checkRateLimit(
    `voice-upload-url:${user.id}`,
    RL_LIMIT,
    RL_WINDOW_S,
  );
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

  if (body.sizeBytes > MAX_VOICE_SAMPLE_BYTES) {
    return NextResponse.json(
      {
        error: 'file_too_large',
        maxBytes: MAX_VOICE_SAMPLE_BYTES,
        gotBytes: body.sizeBytes,
      },
      { status: 413 },
    );
  }

  if (!ALLOWED_VOICE_SAMPLE_CONTENT_TYPES.has(body.contentType)) {
    return NextResponse.json(
      {
        error: 'unsupported_content_type',
        allowed: Array.from(ALLOWED_VOICE_SAMPLE_CONTENT_TYPES),
        got: body.contentType,
      },
      { status: 415 },
    );
  }

  if (!hasAllowedVoiceSampleExtension(body.filename)) {
    return NextResponse.json(
      {
        error: 'unsupported_extension',
        allowed: ALLOWED_VOICE_SAMPLE_EXTENSIONS,
        got: body.filename,
      },
      { status: 415 },
    );
  }

  // Namespace by user so collisions can never cross tenants. The random uuid
  // makes each upload independent; the agent's "current" sample is whatever
  // key was last persisted on agent_profile.voice_sample_r2_key.
  const safe = body.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
  const key = `voice-samples/${user.id}/${randomUUID()}-${safe}`;

  try {
    const intent = await issueWorkspaceUploadIntent(user.id, {
      purpose: 'voice',
      objectKey: key,
      expectedContentType: body.contentType,
      expectedBytes: body.sizeBytes,
      expiresInMs: 600_000,
    });
    const url = await presignUpload(
      key,
      body.contentType,
      600,
      body.sizeBytes,
      { intentToken: intent.intentToken },
    );
    return NextResponse.json({
      key,
      url,
      intentToken: intent.intentToken,
      maxBytes: MAX_VOICE_SAMPLE_BYTES,
    });
  } catch (err) {
    if (err instanceof WorkspaceUploadViewerError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    if (err instanceof WorkspaceMutationInProgressError) {
      return NextResponse.json(
        { error: 'workspace_mutation_in_progress' },
        { status: 409 },
      );
    }
    // Do not echo provider/presign exception text to the client.
    console.error('[voice-sample/upload-url] failed', err);
    return NextResponse.json({ error: 'upload_url_failed' }, { status: 500 });
  }
}

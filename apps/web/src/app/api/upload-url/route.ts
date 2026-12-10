import { NextResponse } from 'next/server';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import {
  issueWorkspaceUploadIntent,
  WorkspaceMutationInProgressError,
  WorkspaceUploadViewerError,
} from '@reeltor/db';
import { presignUpload } from '@reeltor/storage-notify/r2';
import { withAuth } from '@/lib/api';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { checkRateLimit } from '@/lib/rate-limit';
import {
  MAX_UPLOAD_BYTES,
  declaredMimeMatchesFilename,
} from '@/lib/upload-policy';

export const runtime = 'nodejs';

// Restrict uploads to known image/video MIME types. Without this allowlist
// a caller could upload text/html to R2, giving themselves stored XSS on
// the R2 origin domain.
const ALLOWED_CONTENT_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'video/mp4',
  'video/quicktime',
  // Audio (voice notes recorded in-browser or uploaded). Non-executable, so
  // safe to allow alongside image/video — no stored-XSS surface on the R2 origin.
  'audio/webm',
  'audio/ogg',
  'audio/mpeg',
  'audio/mp4',
  'audio/aac',
] as const;

const Body = z.object({
  filename: z.string().min(1).max(200),
  contentType: z.enum(ALLOWED_CONTENT_TYPES).default('image/jpeg'),
  // REQUIRED (mirrors voice-sample/upload-url). If this were .optional() the
  // MAX_UPLOAD_BYTES cap below would never bind for a hand-crafted request that
  // simply omits the field. The authoritative cap is re-checked server-side
  // (HeadObject) before uploaded keys are attached or used; this declared size
  // is an early reject and UX hint, not a trust boundary.
  sizeBytes: z.number().int().nonnegative(),
});

// Per-user cap on presigned upload URLs. A normal session uploads ~20 photos
// at most; 120/minute leaves plenty of headroom while making it impractical
// to burn the R2 PUT budget by spamming the endpoint.
const RL_LIMIT = 120;
const RL_WINDOW_S = 60;

export const POST = withAuth(async (user, req) => {
  // Read-only team members (role 'viewer') cannot mint an R2 PUT URL (which
  // burns org storage feeding photo/media attach flows). No-op for solo agents
  // and manager/agent members. Reject before the subscription gate and presign.
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    throw err;
  }

  const rl = await checkRateLimit(
    `upload-url:${user.id}`,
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

  if (body.sizeBytes > MAX_UPLOAD_BYTES) {
    return NextResponse.json(
      {
        error: 'file_too_large',
        maxBytes: MAX_UPLOAD_BYTES,
        gotBytes: body.sizeBytes,
      },
      { status: 413 },
    );
  }

  // Declared photo MIME must match the filename extension so a caller cannot
  // mint a `.jpg` key while claiming `image/png` (or the reverse). Attachment
  // re-checks the real HeadObject ContentType against the key again later.
  if (!declaredMimeMatchesFilename(body.contentType, body.filename)) {
    return NextResponse.json(
      { error: 'mime_extension_mismatch' },
      { status: 400 },
    );
  }

  const safe = body.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
  const key = `uploads/${user.id}/${randomUUID()}-${safe}`;
  try {
    const intent = await issueWorkspaceUploadIntent(user.id, {
      purpose: 'generic',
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
    return NextResponse.json({ key, url, intentToken: intent.intentToken });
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
    console.error('[upload-url] failed', err);
    return NextResponse.json({ error: 'upload_url_failed' }, { status: 500 });
  }
});

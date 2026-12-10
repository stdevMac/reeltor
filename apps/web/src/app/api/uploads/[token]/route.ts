import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { db, workspaceUploadIntents } from '@reeltor/db';
import {
  PayloadTooLargeError,
  putObjectStream,
  verifyUploadToken,
} from '@reeltor/storage-notify/storage';
import { claimSingleUseToken } from '@/lib/rate-limit';
import { MAX_UPLOAD_BYTES, normalizeContentType } from '@/lib/upload-policy';

export const runtime = 'nodejs';

const ALLOWED_UPLOAD_CONTENT_TYPES = new Set<string>([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'video/mp4',
  'video/quicktime',
  'audio/webm',
  'audio/ogg',
  'audio/mpeg',
  'audio/mp4',
  'audio/x-m4a',
  'audio/aac',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
]);

interface RouteContext {
  params: Promise<{ token: string }>;
}

/**
 * Same-origin upload proxy for `STORAGE_DRIVER=local` and private S3/MinIO
 * (`S3_PROXY_UPLOADS=true`).
 *
 * Security invariants:
 *   1. Validates HMAC-SHA256 signature & expiry on the URL token.
 *   2. Verifies an active (`status='issued'`, unexpired) `workspace_upload_intents`
 *      row matching the token's object key (and `intentToken` when embedded).
 *   3. Enforces the MIME allowlist AND exact match against the issued intent's
 *      `expectedContentType`.
 *   4. Enforces a streaming byte cap (`413 Payload Too Large` immediate abort)
 *      before writing atomically via `.tmp` + `rename` (+ `.meta.json` sidecar)
 *      in local mode, or streaming into private S3/MinIO.
 */
export async function PUT(req: Request, ctx: RouteContext) {
  const { token } = await ctx.params;
  const payload = verifyUploadToken(token);
  if (!payload) {
    return NextResponse.json(
      { error: 'invalid_or_expired_upload_token' },
      { status: 401 },
    );
  }

  // Verify active workspace_upload_intents row so revoked/consumed/expired
  // intents cannot be written to even before the HMAC token expires.
  const whereClause = payload.intentToken
    ? and(
        eq(workspaceUploadIntents.objectKey, payload.key),
        eq(workspaceUploadIntents.intentToken, payload.intentToken),
      )
    : eq(workspaceUploadIntents.objectKey, payload.key);

  const [intent] = await db
    .select({
      id: workspaceUploadIntents.id,
      status: workspaceUploadIntents.status,
      expectedContentType: workspaceUploadIntents.expectedContentType,
      expectedBytes: workspaceUploadIntents.expectedBytes,
      expiresAt: workspaceUploadIntents.expiresAt,
    })
    .from(workspaceUploadIntents)
    .where(whereClause)
    .limit(1);

  if (
    !intent ||
    intent.status !== 'issued' ||
    intent.expiresAt.getTime() <= Date.now()
  ) {
    return NextResponse.json(
      { error: 'upload_intent_invalid' },
      { status: 403 },
    );
  }

  const rawContentType = req.headers.get('content-type');
  const contentType = normalizeContentType(rawContentType);
  const expectedType = normalizeContentType(intent.expectedContentType);
  const tokenType = normalizeContentType(payload.contentType);

  if (
    !contentType ||
    !ALLOWED_UPLOAD_CONTENT_TYPES.has(contentType) ||
    contentType !== expectedType ||
    contentType !== tokenType
  ) {
    return NextResponse.json(
      { error: 'invalid_content_type' },
      { status: 415 },
    );
  }

  // Effective ceiling: tightest of token maxBytes, DB intent expectedBytes
  // (when positive), and global MAX_UPLOAD_BYTES.
  const intentCap =
    intent.expectedBytes > 0 ? intent.expectedBytes : MAX_UPLOAD_BYTES;
  const maxBytes = Math.min(payload.maxBytes, intentCap, MAX_UPLOAD_BYTES);

  // Fast reject when declared Content-Length already exceeds the cap.
  const declaredLenHeader = req.headers.get('content-length');
  if (declaredLenHeader !== null) {
    const declaredLen = Number(declaredLenHeader);
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
      return NextResponse.json(
        { error: 'file_too_large', maxBytes, gotBytes: declaredLen },
        { status: 413 },
      );
    }
  }

  if (!req.body) {
    return NextResponse.json({ error: 'empty_body' }, { status: 400 });
  }

  // SECURITY: enforce single-use upload per token/intent so a signed upload URL
  // cannot be replayed to repeatedly overwrite the object before attach/expiry.
  const claimId =
    payload.intentToken ||
    createHash('sha256').update(token).digest('hex');
  const remainingSec = Math.max(
    60,
    Math.min(600, payload.exp - Math.floor(Date.now() / 1000) + 60),
  );
  const claimed = await claimSingleUseToken(
    `upload:used:${claimId}`,
    remainingSec,
  );
  if (!claimed) {
    return NextResponse.json(
      { error: 'upload_token_already_used' },
      { status: 409 },
    );
  }

  try {
    const { sizeBytes, sha256 } = await putObjectStream(
      payload.key,
      req.body,
      contentType,
      maxBytes,
    );
    return NextResponse.json(
      { ok: true, key: payload.key, sizeBytes, sha256 },
      {
        status: 200,
        headers: {
          ETag: `"${sha256}"`,
          'Cache-Control': 'no-store',
        },
      },
    );
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      return NextResponse.json(
        {
          error: 'file_too_large',
          maxBytes: err.maxBytes,
          gotBytes: err.receivedBytes,
        },
        { status: 413 },
      );
    }
    console.error('[uploads] proxy PUT failed', err);
    return NextResponse.json({ error: 'upload_failed' }, { status: 500 });
  }
}

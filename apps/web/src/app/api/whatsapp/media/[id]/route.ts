/**
 * GET /api/whatsapp/media/:id
 *
 * Auth-gated, ownership-checked media proxy for WhatsApp messages stored in R2.
 *
 * Security model:
 *   - Caller must be authenticated (ensureUser() → 401 on UnauthenticatedError).
 *   - Loads the message JOINed to its conversation and verifies
 *     conversations.userId === caller.id. Any mismatch or missing row → 404
 *     (we don't distinguish not-found vs. not-owned to avoid leaking existence).
 *   - Reads media.r2Key + media.mimeType from the message's JSONB column.
 *   - Streams bytes via getObjectBuffer (real R2 in prod, local-FS dev fallback).
 *   - Caches privately for 1 hour. Never publicly cacheable.
 */

import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import {
  visibleConversationsPredicate,
  db,
  messages,
  conversations,
  resolveWorkspaceScope,
} from '@reeltor/db';
import { getObjectBuffer } from '@reeltor/storage-notify/r2';
import { ensureUser, UnauthenticatedError } from '@/lib/ensure-user';

export const runtime = 'nodejs';

// UUID regex (any version; seeded rows are not v4) — rejects obviously malformed ids before hitting the DB.
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// MIME types WhatsApp actually delivers for inbound media (cross-checked against
// packages/wa-kapso/src/parse-inbound.ts: kinds image/audio/video/document/
// sticker). ONLY these are served inline with their upstream Content-Type.
// Anything else (notably the executable-in-browser image/svg+xml and text/html)
// is forced to a non-inline attachment so it can never run as script in the
// agent's browser session.
const ALLOWED_MEDIA_MIMES = new Set<string>([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'audio/ogg',
  'audio/opus',
  'audio/mpeg',
  'audio/mp4',
]);

type MediaShape = {
  kind?: string;
  r2Key?: string;
  mimeType?: string | null;
};

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  // 1. Auth check.
  let user: Awaited<ReturnType<typeof ensureUser>>;
  try {
    user = await ensureUser();
  } catch (err) {
    if (err instanceof UnauthenticatedError) {
      return new NextResponse('unauthorized', { status: 401 });
    }
    throw err;
  }
  const scope = await resolveWorkspaceScope(user.id);

  const { id } = await params;

  // 2. Validate the id format to avoid a DB round-trip on garbage.
  if (!UUID_RE.test(id)) {
    return new NextResponse('not found', { status: 404 });
  }

  // 3. Load the message JOINed to its conversation to enforce ownership.
  //    A single query with WHERE on both tables is safer than two queries
  //    (no TOCTOU window).
  const [row] = await db
    .select({
      media: messages.media,
      convUserId: conversations.userId,
    })
    .from(messages)
    .innerJoin(conversations, eq(messages.conversationId, conversations.id))
    .where(
      and(
        eq(messages.id, id),
        await visibleConversationsPredicate(scope),
      ),
    )
    .limit(1);

  // 4. Missing row OR not owned by caller → 404 (no distinction to avoid leaking).
  if (!row) {
    return new NextResponse('not found', { status: 404 });
  }

  // 5. Read media JSONB. Missing or wrong shape → 404.
  const media = row.media as MediaShape | null;
  const r2Key = media?.r2Key;
  if (!r2Key) {
    return new NextResponse('not found', { status: 404 });
  }

  // 6. Fetch bytes from R2 (or local-FS fallback in dev).
  let buf: Buffer;
  try {
    buf = await getObjectBuffer(r2Key);
  } catch {
    return new NextResponse('not found', { status: 404 });
  }

  // 7. MIME allowlist. Only known-safe types are served inline with their
  //    upstream Content-Type. Everything else (incl. image/svg+xml, text/html)
  //    is forced to a generic attachment so the browser cannot execute it.
  const upstreamMime = media?.mimeType?.toLowerCase().split(';')[0]?.trim();
  const headers: Record<string, string> = {
    'Cache-Control': 'private, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
    // M5 (defense-in-depth): per-response sandbox CSP. The MIME allowlist +
    // attachment disposition already stop a hostile type from rendering inline,
    // but if the media URL is opened directly as a top-level document (the
    // inbox wraps it in <a target=_blank>), this neuters any script/plugin/
    // form/same-origin capability. Inert for <img>/<audio> subresource use
    // (the CSP sandbox directive only applies when the response is a document).
    'Content-Security-Policy': "default-src 'none'; sandbox",
  };
  if (upstreamMime && ALLOWED_MEDIA_MIMES.has(upstreamMime)) {
    headers['Content-Type'] = upstreamMime;
  } else {
    headers['Content-Type'] = 'application/octet-stream';
    headers['Content-Disposition'] = 'attachment';
  }

  return new NextResponse(new Uint8Array(buf), { headers });
}

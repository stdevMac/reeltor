/**
 * POST /api/listings/import-from-image  (multipart/form-data, field `file`)
 *
 * AI import from a photographed flyer or a portal screenshot.
 *
 *   200 { id, status: 'succeeded', needsReview }  draft created, confirm at
 *                                                /app/listings/new?importId=id
 *   415 unsupported_media_type   not JPEG/PNG/WebP (PDF is not supported)
 *   429 vision_budget_exhausted  monthly vision pool spent for this workspace
 *   503 vision_not_configured    this instance has no vision-capable LLM key
 *   502 extraction_failed        the provider could not read the image
 *
 * NEVER creates a listing. The agent confirms the pre-filled form, because
 * vision misreads price and area often enough that a wrong price on a public
 * listing is a real problem.
 */
import { NextResponse } from 'next/server';
import {
  classificationCapForWorkspace,
  db,
  ImportCapExceededError,
  reserveClassifications,
  workspaceOrgId,
  type WorkspaceScope,
} from '@reeltor/db';
import {
  ACCEPTED_FLYER_MIME_TYPES,
  MAX_FLYER_BYTES,
  FlyerExtractionError,
  extractListingFromImage,
  isFlyerImportConfigured,
} from '@reeltor/storage-notify/listing-from-image';
import { ensureUser } from '@/lib/ensure-user';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { checkRateLimit } from '@/lib/rate-limit';
import { importCapState } from '@/lib/import-cap';
import { createImageImport } from '@/lib/listing-import';

export const runtime = 'nodejs';

const RL_LIMIT = 5;
const RL_WINDOW_S = 60;

export async function POST(req: Request) {
  let user;
  try {
    user = await ensureUser();
  } catch {
    return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  }

  let scope: WorkspaceScope;
  try {
    ({ scope } = await assertNotViewer());
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    throw err;
  }

  const rl = await checkRateLimit(`import-from-image:${user.id}`, RL_LIMIT, RL_WINDOW_S);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', retryAfter: rl.retryAfter },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
    );
  }

  const cap = await importCapState(user.id);
  if (!cap.allowed) {
    return NextResponse.json(
      { error: 'import_limit_exceeded', cap: cap.cap, used: cap.used },
      { status: 429 },
    );
  }

  let file: File | null = null;
  try {
    const form = await req.formData();
    const value = form.get('file');
    if (value instanceof File) file = value;
  } catch {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }
  if (!file) return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  if (!(ACCEPTED_FLYER_MIME_TYPES as readonly string[]).includes(file.type)) {
    return NextResponse.json({ error: 'unsupported_media_type' }, { status: 415 });
  }
  if (file.size > MAX_FLYER_BYTES) {
    return NextResponse.json({ error: 'image_too_large' }, { status: 413 });
  }

  if (!(await isFlyerImportConfigured())) {
    return NextResponse.json({ error: 'vision_not_configured' }, { status: 503 });
  }

  // ONE shared pool with photo classification: same OpenRouter account, same
  // unbilled spend. Reserved BEFORE the provider call so an exhausted pool
  // costs nothing.
  const budget = await db.transaction((tx) =>
    reserveClassifications(tx, {
      userId: user.id,
      orgId: workspaceOrgId(scope),
      count: 1,
      cap: classificationCapForWorkspace(),
    }),
  );
  if (budget.granted === 0) {
    return NextResponse.json(
      { error: 'vision_budget_exhausted', cap: budget.cap },
      { status: 429 },
    );
  }

  let extraction;
  try {
    extraction = await extractListingFromImage({
      bytes: new Uint8Array(await file.arrayBuffer()),
      mimeType: file.type,
    });
  } catch (err) {
    if (err instanceof FlyerExtractionError) {
      console.error('[import-from-image] extraction failed', err.code, err.message);
      return NextResponse.json({ error: 'extraction_failed' }, { status: 502 });
    }
    throw err;
  }

  let created;
  try {
    created = await createImageImport({
      userId: user.id,
      listing: extraction.listing,
      needsReview: extraction.needsReview,
      scope,
      maxImports: cap.cap,
    });
  } catch (err) {
    if (err instanceof ImportCapExceededError) {
      return NextResponse.json(
        { error: 'import_limit_exceeded', cap: err.cap, used: err.used },
        { status: 429 },
      );
    }
    throw err;
  }

  return NextResponse.json(
    { id: created.id, status: 'succeeded', needsReview: extraction.needsReview },
    { status: 200 },
  );
}

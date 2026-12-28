/**
 * POST /api/listings/[id]/photos/attach-import   body: { importId }
 *
 * Second half of "import photos from a portal link" on an EXISTING listing.
 * The first half reuses the ordinary import pipeline unchanged: the media tab
 * POSTs the URL to /api/listings/import-from-url, the worker scrapes it and
 * downloads the photos into R2, and the client polls the existing
 * /api/listings/import-from-url/[id]/photos endpoint. Once photoStatus is
 * terminal, the client calls THIS route to attach those R2 keys to the listing.
 *
 * No worker change is needed, and the attach itself is authorized in-request:
 * loadImportForCurrentWorkspace scopes the import row to the caller's active
 * workspace, so the r2Keys can only ever be the caller's own import output.
 */
import { isUuid } from '@/lib/uuid';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import type { ListingImportPayload } from '@reeltor/db';
import { ensureUser } from '@/lib/ensure-user';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { loadImportForCurrentWorkspace } from '@/lib/listing-import';
import { attachCreatedListingPhotos } from '@/lib/listing-photo-creation';

export const runtime = 'nodejs';

const Body = z.object({ importId: z.string().guid() });

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id: listingId } = await params;
  if (!isUuid(listingId)) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  let user;
  try {
    user = await ensureUser();
  } catch {
    return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  }
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    throw err;
  }

  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }
  const parsed = Body.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }

  const row = await loadImportForCurrentWorkspace(parsed.data.importId, user.id);
  // Unknown OR foreign reads the same: never leak whether the id exists.
  if (!row || row.status !== 'succeeded') {
    return NextResponse.json({ error: 'import_not_found' }, { status: 404 });
  }

  const payload = row.payload as ListingImportPayload;
  const downloaded = payload.downloadedPhotos ?? [];
  // 'pending'/'downloading' means the worker is still writing keys; attaching
  // now would silently drop the rest of the gallery.
  if (payload.photoStatus === 'pending' || payload.photoStatus === 'downloading') {
    return NextResponse.json({ error: 'photos_not_ready' }, { status: 409 });
  }
  if (downloaded.length === 0) {
    return NextResponse.json({ error: 'no_photos' }, { status: 409 });
  }

  const result = await attachCreatedListingPhotos({
    userId: user.id,
    listingId,
    imported: downloaded.map((p) => ({ r2Key: p.r2Key })),
    uploaded: [],
  });
  if (!result.ok) {
    return NextResponse.json(
      { error: result.reason, attached: result.attached },
      { status: 409 },
    );
  }
  return NextResponse.json({ attached: result.attached });
}

import { isUuid } from '@/lib/uuid';
import { NextResponse } from 'next/server';
import { ensureUser } from '@/lib/ensure-user';
import { loadImportForCurrentWorkspace } from '@/lib/listing-import';
import type { ListingImportPayload } from '@reeltor/db';

export const runtime = 'nodejs';

/**
 * Poll target for the async URL import. Returns the listing_imports row's
 * scrape status (pending → succeeded/failed) plus the photoStatus, so the
 * new-listing page can show progress and refresh once the scrape resolves.
 * Ownership-checked; an unknown/foreign id reads as status: null.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  let user;
  try {
    user = await ensureUser();
  } catch {
    return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  }

  const { id } = await params;
  if (!isUuid(id)) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  const row = await loadImportForCurrentWorkspace(id, user.id);
  if (!row) {
    return NextResponse.json({ status: null, photoStatus: null, error: null });
  }

  const payload = row.payload as ListingImportPayload;
  // Never return the raw scrape error string to the browser: worker messages
  // can include provider diagnostics / partial URLs. The UI only needs
  // status + photoStatus + a closed failure taxonomy; failure copy is localized
  // client-side.
  return NextResponse.json({
    status: row.status,
    photoStatus: payload.photoStatus ?? null,
    error: row.status === 'failed' ? 'import_failed' : null,
    // Closed taxonomy only. The raw provider message stays server-side.
    failureCode: row.status === 'failed' ? (payload.failureCode ?? 'unknown') : null,
  });
}

import { isUuid } from '@/lib/uuid';
import { NextResponse } from 'next/server';
import { ensureUser } from '@/lib/ensure-user';
import { loadImportForCurrentWorkspace } from '@/lib/listing-import';
import type { ListingImportPayload } from '@reeltor/db';
import { publicDownload } from '@reeltor/storage-notify/r2';

export const runtime = 'nodejs';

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
    return NextResponse.json({
      photoStatus: null,
      total: 0,
      downloaded: 0,
      photos: [],
    });
  }

  const payload = row.payload as ListingImportPayload;
  const total = (payload.photos ?? []).length;
  const downloadedPhotos = payload.downloadedPhotos ?? [];
  const photoStatus = payload.photoStatus ?? null;

  // Imported listing photos are public assets (they end up on the public
  // listing page), so resolve them the same way every other browser-facing
  // photo path does: publicDownload uses R2_PUBLIC_BASE_URL when set and only
  // falls back to a presigned URL otherwise. Presigned r2.cloudflarestorage.com
  // URLs don't load in this deployment, which is why the import preview showed
  // no images even though the objects were in R2.
  const photos = await Promise.all(
    downloadedPhotos.map(async (p) => ({
      r2Key: p.r2Key,
      url: await publicDownload(p.r2Key, 3600),
    })),
  );

  return NextResponse.json({
    photoStatus,
    total,
    downloaded: downloadedPhotos.length,
    photos,
  });
}

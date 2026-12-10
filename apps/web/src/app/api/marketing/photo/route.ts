import { NextRequest, NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import {
  aggregateRecordPredicate,
  db,
  listingPhotos,
  listings,
  resolveWorkspaceScope,
} from '@reeltor/db';
import { getObjectBuffer, isSafeR2Key } from '@reeltor/storage-notify/r2';
import { ensureUser, UnauthenticatedError } from '@/lib/ensure-user';

export const runtime = 'nodejs';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function contentTypeForKey(key: string): string {
  const lower = key.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

export async function GET(req: NextRequest) {
  let user: Awaited<ReturnType<typeof ensureUser>>;
  try {
    user = await ensureUser();
  } catch (err) {
    if (err instanceof UnauthenticatedError) {
      return new NextResponse('unauthorized', { status: 401 });
    }
    throw err;
  }
  const photoId = req.nextUrl.searchParams.get('photoId') ?? '';
  if (!UUID_RE.test(photoId)) {
    return new NextResponse('not found', { status: 404 });
  }
  const scope = await resolveWorkspaceScope(user.id);

  const [row] = await db
    .select({
      r2Key: listingPhotos.r2Key,
      touchedUpR2Key: listingPhotos.touchedUpR2Key,
    })
    .from(listingPhotos)
    .innerJoin(listings, eq(listings.id, listingPhotos.listingId))
    .where(
      and(
        eq(listingPhotos.id, photoId),
        aggregateRecordPredicate(scope, listings),
      ),
    );

  if (!row) {
    return new NextResponse('not found', { status: 404 });
  }

  const key = row.touchedUpR2Key ?? row.r2Key;
  if (!isSafeR2Key(key)) {
    return new NextResponse('forbidden', { status: 403 });
  }

  try {
    const buf = await getObjectBuffer(key);
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        'Content-Type': contentTypeForKey(key),
        'Cache-Control': 'private, max-age=300',
      },
    });
  } catch {
    return new NextResponse('not found', { status: 404 });
  }
}

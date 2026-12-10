import { NextRequest, NextResponse } from 'next/server';
import { getObjectBuffer, isSafeR2Key } from '@reeltor/storage-notify/r2';
import { ensureUser, UnauthenticatedError } from '@/lib/ensure-user';

// Streams a marketing PNG to the authenticated owner. The key is namespaced
// `users/<userId>/marketing/...`; we verify the prefix matches the caller to
// prevent reading another user's asset (IDOR guard, mirrors /api/videos).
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

  const key = req.nextUrl.searchParams.get('key') ?? '';
  if (!isSafeR2Key(key) || !key.startsWith(`users/${user.id}/marketing/`)) {
    return new NextResponse('forbidden', { status: 403 });
  }

  try {
    const buf = await getObjectBuffer(key);
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        'Content-Type': 'image/png',
        'Cache-Control': 'private, max-age=300',
      },
    });
  } catch {
    return new NextResponse('not found', { status: 404 });
  }
}

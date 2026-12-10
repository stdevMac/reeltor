import { NextResponse } from 'next/server';
import { getSetting } from '@reeltor/db';
import { isValidIndexNowKey } from '@/lib/indexnow';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Serves the configured IndexNow verification key for `keyLocation` validation.
 * Returns 404 when `INDEXNOW_KEY` is unset or malformed.
 */
export async function GET() {
  const key = (await getSetting('INDEXNOW_KEY').catch(() => undefined))?.trim();
  if (!isValidIndexNowKey(key)) {
    return new NextResponse('Not found', { status: 404 });
  }
  return new NextResponse(key, {
    status: 200,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'public, max-age=300, s-maxage=300',
    },
  });
}

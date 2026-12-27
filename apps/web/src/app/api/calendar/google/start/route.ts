import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getSettings } from '@reeltor/db';
import { ensureUser } from '@/lib/ensure-user';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { env } from '@/env';
import { GOOGLE_CALENDAR_SCOPES } from '@reeltor/scheduling/calendar';

export const runtime = 'nodejs';

function signState(userId: string, nonce: string): string {
  const payload = `${userId}.${nonce}`;
  const sig = createHmac('sha256', env.AUTH_SECRET).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

export async function GET() {
  const settings = await getSettings([
    'GOOGLE_CALENDAR_CLIENT_ID',
    'GOOGLE_CALENDAR_CLIENT_SECRET',
    'APP_URL',
  ]);
  const clientId =
    settings.GOOGLE_CALENDAR_CLIENT_ID?.trim() || env.GOOGLE_CALENDAR_CLIENT_ID;
  const clientSecret =
    settings.GOOGLE_CALENDAR_CLIENT_SECRET?.trim() ||
    env.GOOGLE_CALENDAR_CLIENT_SECRET;
  const appUrl = settings.APP_URL?.trim() || env.APP_URL;

  if (!clientId || !clientSecret) {
    return new NextResponse('Not found', { status: 404 });
  }
  let user: Awaited<ReturnType<typeof ensureUser>>;
  try {
    user = await ensureUser();
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return new NextResponse('Forbidden', { status: 403 });
    }
    return NextResponse.redirect(new URL('/sign-in', appUrl));
  }

  const nonce = randomBytes(16).toString('hex');
  const state = signState(user.id, nonce);
  const redirectUri = `${appUrl.replace(/\/+$/, '')}/api/calendar/google/callback`;
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: GOOGLE_CALENDAR_SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    state,
  });
  const res = NextResponse.redirect(
    `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
  );
  res.cookies.set('gcal_oauth_state', state, {
    httpOnly: true,
    sameSite: 'lax',
    secure: appUrl.startsWith('https'),
    path: '/',
    maxAge: 600,
  });
  return res;
}

export function __verifyStateForTests(
  cookieState: string,
  queryState: string,
): boolean {
  if (cookieState.length !== queryState.length) return false;
  try {
    return timingSafeEqual(
      Buffer.from(cookieState),
      Buffer.from(queryState),
    );
  } catch {
    return false;
  }
}

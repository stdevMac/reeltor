import { createHmac, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import {
  agentCalendarConnections,
  db,
  encryptSecret,
  getSettings,
  resolveSettingsEncryptionKey,
  users,
} from '@reeltor/db';
import { googleCalendarProvider } from '@reeltor/scheduling/calendar';
import { ensureUser } from '@/lib/ensure-user';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { env } from '@/env';

export const runtime = 'nodejs';

function verifyState(cookieState: string | undefined, queryState: string | null): boolean {
  if (!cookieState || !queryState) return false;
  if (cookieState.length !== queryState.length) return false;
  try {
    if (!timingSafeEqual(Buffer.from(cookieState), Buffer.from(queryState))) {
      return false;
    }
  } catch {
    return false;
  }
  // Also re-check HMAC so a stolen cookie alone is not enough without AUTH_SECRET knowledge.
  const parts = queryState.split('.');
  if (parts.length !== 3) return false;
  const [userId, nonce, sig] = parts;
  const expected = createHmac('sha256', env.AUTH_SECRET)
    .update(`${userId}.${nonce}`)
    .digest('hex');
  if (expected.length !== sig.length) return false;
  try {
    return timingSafeEqual(Buffer.from(expected), Buffer.from(sig));
  } catch {
    return false;
  }
}

export async function GET(req: Request) {
  // Auth + viewer gate first so a Viewer never learns whether Google Calendar
  // is configured, and so runtime enforcement can observe resolveWorkspaceScope.
  let user: Awaited<ReturnType<typeof ensureUser>> | null = null;
  try {
    const resolved = await assertNotViewer();
    user = resolved.user;
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    user = null;
  }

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

  const url = new URL(req.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const cookieHeader = req.headers.get('cookie') ?? '';
  const cookieState = cookieHeader
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith('gcal_oauth_state='))
    ?.slice('gcal_oauth_state='.length);

  const fail = async () => {
    const locale = user
      ? (
          await db
            .select({ locale: users.locale })
            .from(users)
            .where(eq(users.id, user!.id))
            .limit(1)
        )[0]?.locale ?? 'en'
      : 'en';
    const res = NextResponse.redirect(
      new URL(`/${locale}/app/settings?calendar=error`, appUrl),
    );
    res.cookies.set('gcal_oauth_state', '', { maxAge: 0, path: '/' });
    return res;
  };

  if (!user || !code || !verifyState(cookieState, state)) {
    return fail();
  }

  // State embeds userId; refuse mismatches.
  const stateUserId = state!.split('.')[0];
  if (stateUserId !== user.id) return fail();

  try {
    // Must match encryptionKey() in apps/worker/src/calendar-sync.ts.
    const key =
      process.env.WA_AUTH_ENCRYPTION_KEY || resolveSettingsEncryptionKey();
    const tokens = await googleCalendarProvider.exchangeCode({
      code,
      redirectUri: `${appUrl.replace(/\/+$/, '')}/api/calendar/google/callback`,
      clientId,
      clientSecret,
    });
    const now = new Date();
    await db
      .insert(agentCalendarConnections)
      .values({
        userId: user.id,
        provider: 'google',
        accountEmail: tokens.accountEmail,
        externalCalendarId: 'primary',
        accessTokenEncrypted: encryptSecret(tokens.accessToken, key),
        refreshTokenEncrypted: tokens.refreshToken
          ? encryptSecret(tokens.refreshToken, key)
          : null,
        tokenExpiresAt: tokens.expiresAt,
        scopes: googleCalendarProvider.scopes.join(' '),
        readBusyEnabled: true,
        writeEventsEnabled: true,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          agentCalendarConnections.userId,
          agentCalendarConnections.provider,
        ],
        set: {
          accountEmail: tokens.accountEmail,
          accessTokenEncrypted: encryptSecret(tokens.accessToken, key),
          ...(tokens.refreshToken
            ? {
                refreshTokenEncrypted: encryptSecret(tokens.refreshToken, key),
              }
            : {}),
          tokenExpiresAt: tokens.expiresAt,
          scopes: googleCalendarProvider.scopes.join(' '),
          lastSyncError: null,
          updatedAt: now,
        },
      });

    const [owner] = await db
      .select({ locale: users.locale })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1);
    const res = NextResponse.redirect(
      new URL(
        `/${owner?.locale ?? 'en'}/app/settings?calendar=connected`,
        appUrl,
      ),
    );
    res.cookies.set('gcal_oauth_state', '', { maxAge: 0, path: '/' });
    return res;
  } catch (err) {
    console.error('[calendar/google/callback] failed', err);
    return fail();
  }
}

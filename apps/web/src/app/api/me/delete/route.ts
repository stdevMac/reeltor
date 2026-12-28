import { NextResponse } from 'next/server';
import { z } from 'zod';
import { locales, type Locale } from '@reeltor/i18n';
import { ensureUser } from '@/lib/ensure-user';
import { handleApiError } from '@/lib/api';
import { deleteAccount, ownsTeamWithMembers } from '@/lib/account-deletion';
import { checkRateLimit } from '@/lib/rate-limit';

export const runtime = 'nodejs';

// Destructive endpoint: keep accidental double-submits and scripted retries
// from hammering the multi-table delete path.
const RL_LIMIT = 3;
const RL_WINDOW_S = 60;

// Track 04 — DELETE /api/me
//
// GDPR/CCPA "delete my account". The endpoint sits at /api/me/delete
// rather than DELETE /api/me because the existing /api/me route already
// handles GET + PATCH, and Next 15 file-routing colocates handlers in a
// single route.ts — keeping deletion in its own folder makes the path
// greppable and isolates the typed-confirmation logic from the
// brand-update flow.
//
// Required body shape: { confirm: "DELETE <user.email>", locale?: Locale }
// The exact-match confirmation is enforced server-side so a misbehaving
// client can't bypass the modal's typed gate.

const BodySchema = z.object({
  confirm: z.string(),
  locale: z.string().optional(),
});

function isLocale(value: string | undefined): value is Locale {
  return (
    typeof value === 'string' && (locales as readonly string[]).includes(value)
  );
}

function refererLocale(req: Request): Locale | null {
  const ref = req.headers.get('referer');
  if (!ref) return null;
  const m = ref.match(/^https?:\/\/[^/]+\/(es-AR|en|pt-BR)(?=\/|$|\?)/);
  if (m && m[1] && isLocale(m[1])) return m[1] as Locale;
  return null;
}

export async function DELETE(req: Request) {
  try {
    const user = await ensureUser();
    const rl = await checkRateLimit(
      `me-delete:${user.id}`,
      RL_LIMIT,
      RL_WINDOW_S,
    );
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'rate_limited', retryAfter: rl.retryAfter },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
      );
    }

    let body: z.infer<typeof BodySchema>;
    try {
      body = BodySchema.parse(await req.json());
    } catch {
      return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
    }

    // Hard gate — must type the exact `DELETE <email>` phrase.
    const expected = `DELETE ${user.email}`;
    if (body.confirm !== expected) {
      return NextResponse.json(
        { error: 'confirmation_mismatch' },
        { status: 400 },
      );
    }

    if (await ownsTeamWithMembers(user.id)) {
      return NextResponse.json(
        { error: 'owns_team_with_members' },
        { status: 409 },
      );
    }

    const result = await deleteAccount(user.id);
    if (!result.ok) {
      if (result.reason !== 'db_error') {
        return NextResponse.json(
          { error: result.reason },
          { status: 409 },
        );
      }
      if (result.detail) {
        console.error('[me.delete] db_error', {
          userId: user.id,
          detail: result.detail,
        });
      }
      return NextResponse.json({ error: 'db_error' }, { status: 500 });
    }

    // Local identity removal. The users row (and cascaded data) is already gone
    // above via deleteAccount(user.id). Clear the Auth.js session so the client
    // isn't left holding a JWT for a deleted user.
    // Note: this cookie-clear is opportunistic — the real safety net is that the
    // orphaned JWT can no longer resolve to a (now-deleted) user row in ensureUser.
    try {
      const { signOut } = await import('@/auth');
      await signOut({ redirect: false });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[me.delete] signOut failed', {
        userId: user.id,
        err: err instanceof Error ? err.message : String(err),
      });
    }

    const locale: Locale = isLocale(body.locale)
      ? body.locale
      : (refererLocale(req) ?? 'en');

    return NextResponse.json({ ok: true, redirect: `/${locale}` });
  } catch (err) {
    // ensureUser() throws UnauthenticatedError → 401; anything else → 500.
    return handleApiError(err);
  }
}

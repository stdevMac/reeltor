import { cache } from 'react';
import { and, asc, eq, sql } from 'drizzle-orm';
import { db, users, type User } from '@reeltor/db';
import { getLocale } from 'next-intl/server';
import { isLocale } from '@reeltor/i18n';
import { auth } from '@/auth';
import { assertDevBypassSafe } from '@/lib/dev-bypass-guard';

// ─────────────────────────────────────────────────────────────────────────────
// DEV_BYPASS_AUTH — the ONE supported escape hatch for headless/local smoke.
// Must be exactly "1". When active, ensureUser() returns a deterministic
// synthetic/seeded user instead of consulting Auth.js. This is the ONLY code
// path that bypasses authentication.
// ─────────────────────────────────────────────────────────────────────────────

const DEV_BYPASS_FLAG = process.env.DEV_BYPASS_AUTH;
export const DEV_BYPASS_ACTIVE = DEV_BYPASS_FLAG === '1';

// S4: refuse when NODE_ENV=production OR APP_URL/AUTH_URL is production-facing,
// independent of NODE_ENV (containers often ship NODE_ENV unset with a real
// APP_URL — that previously disabled auth entirely if the flag leaked).
assertDevBypassSafe();

const DEV_USER_EMAIL = 'emily.chen@reeltor.local';

// Locale → seeded email so dev-bypass lands on a stable persona per URL.
// Mirrors `pnpm -F @reeltor/db seed`.
const LOCALE_TO_DEV_EMAIL: Record<string, string> = {
  en: DEV_USER_EMAIL,
  'es-AR': 'mateo.iglesias@reeltor.local',
  'pt-BR': 'luana.ferreira@reeltor.local',
};

const REFERER_LOCALE_RE = /^https?:\/\/[^/]+\/(en|es-AR|pt-BR)(?=\/|$|\?)/;

async function resolveDevEmail(): Promise<string> {
  try {
    const { headers } = await import('next/headers');
    const hs = await headers();
    const ref = hs.get('referer') ?? hs.get('referrer');
    if (ref) {
      const m = ref.match(REFERER_LOCALE_RE);
      if (m && m[1] && LOCALE_TO_DEV_EMAIL[m[1]]) {
        return LOCALE_TO_DEV_EMAIL[m[1]]!;
      }
    }
  } catch {
    // headers() throws outside a request context; fall through.
  }
  try {
    const locale = await getLocale();
    return LOCALE_TO_DEV_EMAIL[locale] ?? DEV_USER_EMAIL;
  } catch {
    return DEV_USER_EMAIL;
  }
}

if (DEV_BYPASS_ACTIVE && process.env.NODE_ENV !== 'test') {
  // eslint-disable-next-line no-console
  console.warn(
    '\n' +
      '╔══════════════════════════════════════════════════════════════════╗\n' +
      '║  DEV_BYPASS_AUTH=1 — Auth.js is DISABLED.                        ║\n' +
      '║  ensureUser() returns a synthetic dev user with no real session. ║\n' +
      '║  DO NOT enable this in production or against shared data.        ║\n' +
      '╚══════════════════════════════════════════════════════════════════╝\n',
  );
}

export class UnauthenticatedError extends Error {
  constructor() {
    super('unauthenticated');
    this.name = 'UnauthenticatedError';
  }
}

export async function ensureUser(): Promise<User> {
  if (DEV_BYPASS_ACTIVE) {
    const email = await resolveDevEmail();
    const [existing] = await db
      .select()
      .from(users)
      .where(eq(users.email, email));
    if (existing) return existing;
    if (email !== DEV_USER_EMAIL) {
      const [enFallback] = await db
        .select()
        .from(users)
        .where(eq(users.email, DEV_USER_EMAIL));
      if (enFallback) return enFallback;
    }
    const [anyUser] = await db
      .select()
      .from(users)
      .orderBy(asc(users.createdAt))
      .limit(1);
    if (anyUser) {
      if (
        process.env.NODE_ENV !== 'test' &&
        anyUser.email.endsWith('@test.local')
      ) {
        // eslint-disable-next-line no-console
        console.warn(
          `[ensure-user] Dev-bypass fallback picked a leaked test fixture: ` +
            `email=${anyUser.email}. Run \`pnpm -F @reeltor/db seed\`.`,
        );
      }
      return anyUser;
    }
    const [created] = await db
      .insert(users)
      .values({ email: DEV_USER_EMAIL })
      .returning();
    if (!created) throw new Error('dev bypass: failed to create user');
    return created;
  }

  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) throw new UnauthenticatedError();
  const [existing] = await db.select().from(users).where(eq(users.id, userId));
  if (existing) return existing;
  // The adapter creates the row at sign-in, so a missing row here is an
  // inconsistency, not a first-login. Treat as unauthenticated.
  throw new UnauthenticatedError();
}

export const ensureUserCached = cache(ensureUser);

/**
 * Persist the locale the user is actively browsing so locale-unaware senders
 * (Stripe webhook, video worker, welcome email) can localise links + copy.
 *
 * Call from the localed app layout with the ROUTE locale — never getLocale(),
 * which falls back to the default locale in API routes and would clobber the
 * stored value with es-AR for an English user hitting /api/*. Best-effort: a
 * write failure never blocks the page. Caller guards on a change to avoid a
 * write on every render.
 */
export async function syncUserLocale(
  userId: string,
  locale: string,
): Promise<void> {
  if (!isLocale(locale)) return;
  try {
    await db
      .update(users)
      .set({ locale })
      // IS DISTINCT FROM (not <>): a NULL current locale — every user until
      // their first localed request — is "distinct from" any value, so the
      // first write actually lands. With `ne` (SQL <>) a NULL row yields NULL
      // (not true), the predicate fails, and the locale never persisted.
      .where(
        and(
          eq(users.id, userId),
          sql`${users.locale} IS DISTINCT FROM ${locale}`,
        ),
      );
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[ensure-user] locale sync failed', err);
  }
}

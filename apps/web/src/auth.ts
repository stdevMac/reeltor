import NextAuth, { type NextAuthConfig } from 'next-auth';
import Credentials from 'next-auth/providers/credentials';
import Google from 'next-auth/providers/google';
import Resend from 'next-auth/providers/resend';
import { DrizzleAdapter } from '@auth/drizzle-adapter';
import { and, eq, isNull, sql } from 'drizzle-orm';
import {
  db,
  users,
  accounts,
  sessions,
  verificationTokens,
  getSettings,
  needsInitialSetup,
  verifyPassword,
  verifyPasswordDummy,
} from '@reeltor/db';
import { defaultLocale, isLocale } from '@reeltor/i18n';
import { sendAuthMagicLinkEmail } from '@reeltor/storage-notify';
import { checkRateLimit, clientIpFromHeaders } from '@/lib/rate-limit';
import { autoAcceptPendingInvitation } from '@/lib/team-join';
import { runPostUserCreated } from '@/lib/post-user-created';
import { parseRegistrationMode } from '@/lib/instance-config';
import authConfig from './auth.config';

// Guesses are stopped per visitor, not per account: anyone can type someone
// else's email, so a low account-wide limit would let them lock the owner out.
// The account-wide lock is the backstop against guessing from many addresses.
export const MAX_LOGIN_ATTEMPTS_PER_IP_AND_EMAIL = 10;
export const MAX_FAILED_LOGIN_ATTEMPTS = 100;
export const LOGIN_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes

function isRealValue(value: string | undefined): boolean {
  const trimmed = value?.trim();
  return Boolean(trimmed && trimmed !== 'placeholder');
}

// Resolve the recipient's locale from the NEXT_LOCALE cookie (set by next-intl
// when they browsed /{locale}/sign-in). Defaults to the app default when absent.
async function resolveLocaleFromCookie(): Promise<'en' | 'es-AR' | 'pt-BR'> {
  try {
    const { cookies } = await import('next/headers');
    const cookieLocale = (await cookies()).get('NEXT_LOCALE')?.value;
    if (isLocale(cookieLocale)) return cookieLocale;
  } catch {
    // cookies() throws outside a request scope; fall through to the default.
  }
  return defaultLocale;
}

/** Where Auth.js sends the visitor after it has emailed a link. */
const MAGIC_LINK_REQUESTED = '/api/auth/verify-request?provider=resend&type=email';

/**
 * Decide whether a requested sign-in link is created and emailed. A refused
 * request goes to the same "check your email" page, so the form does not
 * reveal who has an account.
 */
export async function allowMagicLinkRequest(input: {
  email: string | null | undefined;
  registrationMode: 'invite' | 'open' | 'closed';
}): Promise<true | string> {
  const email = input.email?.trim().toLowerCase();
  if (!email) return MAGIC_LINK_REQUESTED;
  const ip = await resolveClientIpFromRequest();
  const byIp = await checkRateLimit(`auth:magic:ip:${ip}`, 10, 900);
  const byEmail = byIp.allowed
    ? await checkRateLimit(`auth:magic:email:${email}`, 5, 900)
    : byIp;
  if (!byEmail.allowed) {
    console.warn('[auth] magic link not sent: too many requests');
    return MAGIC_LINK_REQUESTED;
  }
  if (await verifyMagicLinkSignIn({ email, registrationMode: input.registrationMode })) {
    return true;
  }
  console.info('[auth] magic link not sent: address has no account here');
  return MAGIC_LINK_REQUESTED;
}

/**
 * Email a sign-in link. The send is not awaited: only real accounts get one, so
 * waiting for the mail server, or passing on its error, would reveal them.
 */
export async function sendMagicLink(input: {
  identifier: string;
  url: string;
  from?: string;
}): Promise<void> {
  const locale = await resolveLocaleFromCookie();
  void sendAuthMagicLinkEmail({
    to: input.identifier,
    url: input.url,
    locale,
    from: input.from,
  }).catch((err: unknown) => {
    console.error('[auth] magic link email failed', err);
  });
}

async function resolveClientIpFromRequest(request?: Request): Promise<string> {
  if (request?.headers) {
    return clientIpFromHeaders(request.headers);
  }
  try {
    const { headers } = await import('next/headers');
    return clientIpFromHeaders(await headers());
  } catch {
    return 'unknown';
  }
}

/**
 * Authorize email + password credentials using scrypt verification, per-IP and
 * per-IP-and-email rate limiting, and an atomic SQL account lockout.
 * Exported for unit tests.
 */
export async function authorizeCredentials(
  credentials: Partial<Record<string, unknown>> | undefined,
  request?: Request,
): Promise<{
  id: string;
  email: string;
  name: string | null;
  image: string | null;
  role: 'admin' | 'member';
  sessionVersion: number;
} | null> {
  const rawEmail = typeof credentials?.email === 'string' ? credentials.email : '';
  const rawPassword =
    typeof credentials?.password === 'string' ? credentials.password : '';
  const email = rawEmail.trim().toLowerCase();

  if (!email || !rawPassword) {
    return null;
  }

  const ip = await resolveClientIpFromRequest(request);
  const ipRl = await checkRateLimit(`auth:login:ip:${ip}`, 30, 900);
  if (!ipRl.allowed) {
    return null;
  }

  const rl = await checkRateLimit(
    `auth:login:${ip}:${email}`,
    MAX_LOGIN_ATTEMPTS_PER_IP_AND_EMAIL,
    900,
  );
  if (!rl.allowed) {
    return null;
  }

  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  if (!user || !user.passwordHash) {
    await verifyPasswordDummy(rawPassword);
    return null;
  }

  const now = new Date();
  if (user.lockedUntil && user.lockedUntil > now) {
    await verifyPasswordDummy(rawPassword);
    return null;
  }

  const valid = await verifyPassword(rawPassword, user.passwordHash);
  if (!valid) {
    // Atomic SQL increment prevents concurrent login attempts from racing past
    // MAX_FAILED_LOGIN_ATTEMPTS. If a prior lockout expired, restart from 1.
    // postgres-js cannot bind a raw Date inside sql``, so pass ISO strings.
    const nowIso = now.toISOString();
    const nextLockUntilIso = new Date(now.getTime() + LOGIN_LOCKOUT_MS).toISOString();
    await db
      .update(users)
      .set({
        failedLoginAttempts: sql`CASE
          WHEN ${users.lockedUntil} IS NOT NULL AND ${users.lockedUntil} <= ${nowIso}::timestamptz THEN 1
          ELSE ${users.failedLoginAttempts} + 1
        END`,
        lockedUntil: sql`CASE
          WHEN (CASE
            WHEN ${users.lockedUntil} IS NOT NULL AND ${users.lockedUntil} <= ${nowIso}::timestamptz THEN 1
            ELSE ${users.failedLoginAttempts} + 1
          END) >= ${MAX_FAILED_LOGIN_ATTEMPTS} THEN ${nextLockUntilIso}::timestamptz
          ELSE NULL
        END`,
      })
      .where(eq(users.id, user.id));

    return null;
  }

  if (user.failedLoginAttempts > 0 || user.lockedUntil !== null) {
    await db
      .update(users)
      .set({
        failedLoginAttempts: 0,
        lockedUntil: null,
      })
      .where(eq(users.id, user.id));
  }

  return {
    id: user.id,
    email: user.email,
    name: user.name,
    image: user.image,
    role: user.role,
    sessionVersion: user.sessionVersion,
  };
}

/**
 * Guard Google OAuth sign-ins against registration-mode bypass and
 * unverified-email account takeover.
 *
 * We intentionally DO NOT enable blind email account linking on the
 * Google provider. Instead:
 *  - If no user with the Google email exists yet: allow creation ONLY when
 *    `REGISTRATION_MODE=open` (blocks invite-only & closed bypass).
 *  - If a user with that email already exists:
 *      - Reject if `existingUser.emailVerified === null` (prevents an attacker
 *        who pre-registered an unverified Credentials account from hijacking
 *        the victim's Google login).
 *      - If `existingUser.emailVerified !== null`, safely link the verified
 *        Google account row so verified users are never locked out.
 */
export async function verifyGoogleOAuthSignIn(input: {
  email?: string | null;
  emailVerifiedByProvider?: boolean;
  providerAccountId?: string;
  accountType?: string;
  accessToken?: string | null;
  refreshToken?: string | null;
  expiresAt?: number | null;
  tokenType?: string | null;
  scope?: string | null;
  idToken?: string | null;
  sessionState?: string | null;
  registrationMode: 'invite' | 'open' | 'closed';
}): Promise<boolean | string> {
  if (!input.email || input.emailVerifiedByProvider !== true) {
    return false;
  }
  const email = input.email.trim().toLowerCase();

  // Already linked: a plain return visit.
  if (input.providerAccountId) {
    const [linked] = await db
      .select({
        id: users.id,
        email: users.email,
        emailVerified: users.emailVerified,
        passwordHash: users.passwordHash,
      })
      .from(accounts)
      .innerJoin(users, eq(users.id, accounts.userId))
      .where(
        and(
          eq(accounts.provider, 'google'),
          eq(accounts.providerAccountId, input.providerAccountId),
        ),
      )
      .limit(1);
    if (linked) {
      if (!googleMayOpen(linked, email)) return '/sign-in?error=GoogleAddressChanged';
      // Accounts created before v1.5 were never marked verified.
      await markGoogleEmailVerified(linked.id, email);
      return true;
    }
  }

  const [existing] = await db
    .select({
      id: users.id,
      emailVerified: users.emailVerified,
    })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  if (!existing) {
    return canSelfRegister(input.registrationMode);
  }

  // SECURITY: never link Google OAuth to an unverified account!
  if (existing.emailVerified === null) {
    return false;
  }

  if (input.providerAccountId) {
    await db
      .insert(accounts)
      .values({
        userId: existing.id,
        type: input.accountType ?? 'oauth',
        provider: 'google',
        providerAccountId: input.providerAccountId,
        access_token: input.accessToken ?? null,
        refresh_token: input.refreshToken ?? null,
        expires_at: input.expiresAt ?? null,
        token_type: input.tokenType ?? null,
        scope: input.scope ?? null,
        id_token: input.idToken ?? null,
        session_state: input.sessionState ?? null,
      })
      .onConflictDoNothing();
  }

  return true;
}

/**
 * Google opens the account with its own address. Another address is accepted
 * only for an account that Google alone created before v1.5 (never verified, no
 * password) and whose Google address changed since. Any other mismatch may be a
 * link someone else added.
 */
export function googleMayOpen(
  user: { email: string; emailVerified: Date | null; passwordHash: string | null },
  googleEmail: string | null | undefined,
): boolean {
  return (
    user.email === googleEmail?.trim().toLowerCase() ||
    (user.emailVerified === null && user.passwordHash === null)
  );
}

/**
 * Auth.js links a new Google account to whoever is signed in, whatever its
 * address. Someone who registered another person's email could add their own
 * Google account that way and keep access after the owner recovers it.
 */
export async function settleGoogleLink(input: {
  userId: string;
  providerAccountId: string;
  googleEmail: string | null | undefined;
}): Promise<void> {
  const email = input.googleEmail?.trim().toLowerCase();
  const [user] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, input.userId))
    .limit(1);
  if (!email || user?.email !== email) {
    await db
      .delete(accounts)
      .where(
        and(
          eq(accounts.provider, 'google'),
          eq(accounts.providerAccountId, input.providerAccountId),
        ),
      );
    return;
  }
  if (!(await markGoogleEmailVerified(input.userId, email))) return;
  try {
    await autoAcceptPendingInvitation({ email, userId: input.userId });
  } catch (err) {
    console.error('[auth] auto-accept invitation failed', err);
  }
}

/**
 * Marks the address verified when it is the one Google vouched for. Joins no
 * team: a returning user answers an invitation on its own page.
 */
export async function markGoogleEmailVerified(
  userId: string,
  googleEmail: string | null | undefined,
): Promise<boolean> {
  const email = googleEmail?.trim().toLowerCase();
  if (!email) return false;
  const [verified] = await db
    .update(users)
    .set({ emailVerified: new Date() })
    .where(
      and(eq(users.id, userId), eq(users.email, email), isNull(users.emailVerified)),
    )
    .returning({ id: users.id });
  return Boolean(verified);
}

/**
 * Guard Email Magic Link (Resend/SMTP) sign-ins against `REGISTRATION_MODE=invite|closed`
 * bypass. Enforced BEFORE dispatching the verification email AND on callback:
 *  - Existing users may always sign in with magic link.
 *  - New users (no matching email row) are allowed ONLY when `registrationMode === 'open'`.
 */
export async function verifyMagicLinkSignIn(input: {
  email?: string | null;
  registrationMode: 'invite' | 'open' | 'closed';
}): Promise<boolean> {
  const email = input.email?.trim().toLowerCase();
  if (!email) return false;

  const [existing] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  if (existing) {
    return true;
  }
  return canSelfRegister(input.registrationMode);
}

/**
 * New accounts need open registration AND a finished first-run setup. The first
 * user row closes /setup for good, so a member signing up before the operator
 * would leave the instance without any admin.
 */
async function canSelfRegister(
  registrationMode: 'invite' | 'open' | 'closed',
): Promise<boolean> {
  return registrationMode === 'open' && !(await needsInitialSetup());
}

/**
 * Drop a password and linked accounts from before anyone proved they own the
 * mailbox.
 *
 * Password sign-up does not verify the address, so an attacker can register a
 * victim's email first. When the real owner later follows a magic link, Auth.js
 * marks the row verified and the attacker's logins would keep working on it.
 * Called only once a magic link has been followed; the owner can set a new
 * password through "Forgot password", and Google links again by itself.
 */
export async function discardUnverifiedLogins(
  email: string | null | undefined,
): Promise<void> {
  const normalized = email?.trim().toLowerCase();
  if (!normalized) return;
  await db.transaction(async (tx) => {
    const [user] = await tx
      .update(users)
      .set({
        passwordHash: null,
        sessionVersion: sql`${users.sessionVersion} + 1`,
      })
      .where(and(eq(users.email, normalized), isNull(users.emailVerified)))
      .returning({ id: users.id });
    if (user) await tx.delete(accounts).where(eq(accounts.userId, user.id));
  });
}

const AUTH_SETTING_KEYS = [
  'AUTH_GOOGLE_ID',
  'AUTH_GOOGLE_SECRET',
  'EMAIL_PROVIDER',
  'EMAIL_FROM',
  'RESEND_API_KEY',
  'SMTP_HOST',
  'REGISTRATION_MODE',
] as const;

async function buildDynamicAuthConfig(): Promise<NextAuthConfig> {
  const settings = await getSettings(AUTH_SETTING_KEYS);
  const registrationMode = parseRegistrationMode(settings.REGISTRATION_MODE);

  const providers: NextAuthConfig['providers'] = [
    Credentials({
      id: 'credentials',
      name: 'Email & Password',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
      },
      authorize: async (credentials, request) =>
        authorizeCredentials(credentials, request),
    }),
  ];

  // Dynamically register Google OAuth ONLY when both client ID and secret are configured.
  if (isRealValue(settings.AUTH_GOOGLE_ID) && isRealValue(settings.AUTH_GOOGLE_SECRET)) {
    providers.push(
      Google({
        clientId: settings.AUTH_GOOGLE_ID!,
        clientSecret: settings.AUTH_GOOGLE_SECRET!,
        // SECURITY: deliberately omitted allowDangerousEmailAccountLinking.
        // Verified-only linking is enforced by verifyGoogleOAuthSignIn below.
      }),
    );
  }

  // Dynamically register Email magic-link ONLY when email delivery is configured.
  const emailProvider = (settings.EMAIL_PROVIDER ?? 'log').trim().toLowerCase();
  const hasResend = isRealValue(settings.RESEND_API_KEY);
  const hasSmtp = emailProvider === 'smtp' && isRealValue(settings.SMTP_HOST);
  if (hasResend || hasSmtp) {
    providers.push(
      Resend({
        apiKey: settings.RESEND_API_KEY ?? 'smtp-transport',
        from: settings.EMAIL_FROM ?? 'Realtor <no-reply@localhost>',
        sendVerificationRequest: ({ identifier, url }) =>
          sendMagicLink({
            identifier,
            url,
            from: settings.EMAIL_FROM ?? undefined,
          }),
      }),
    );
  }

  return {
    ...authConfig,
    adapter: DrizzleAdapter(db, {
      usersTable: users,
      accountsTable: accounts,
      sessionsTable: sessions,
      verificationTokensTable: verificationTokens,
    }),
    // JWT sessions are revocable per-user via `users.session_version` checked
    // in the jwt callback below. Cap lifetime at 7 days.
    session: { strategy: 'jwt', maxAge: 60 * 60 * 24 * 7 },
    providers,
    callbacks: {
      ...authConfig.callbacks,
      // Arrow syntax keeps the static invite-auto-accept test invariant intact:
      // signIn NEVER auto-joins teams — only verified Google OAuth linking is checked.
      signIn: async ({ account, profile, user, email }) => {
        if (account?.provider === 'google') {
          return verifyGoogleOAuthSignIn({
            email: (profile?.email ?? user?.email) ?? null,
            emailVerifiedByProvider: Boolean(profile?.email_verified),
            providerAccountId: account.providerAccountId,
            accountType: account.type,
            accessToken: account.access_token ?? null,
            refreshToken: account.refresh_token ?? null,
            expiresAt: account.expires_at ?? null,
            tokenType: account.token_type ?? null,
            scope: account.scope ?? null,
            idToken: account.id_token ?? null,
            sessionState:
              typeof account.session_state === 'string'
                ? account.session_state
                : null,
            registrationMode,
          });
        }
        if (account?.provider === 'resend') {
          // Only a followed link proves mailbox ownership.
          if (email?.verificationRequest) {
            return allowMagicLinkRequest({ email: user?.email, registrationMode });
          }
          const allowed = await verifyMagicLinkSignIn({
            email: user?.email ?? null,
            registrationMode,
          });
          if (allowed) await discardUnverifiedLogins(user?.email);
          return allowed;
        }
        return true;
      },
      jwt: async ({ token, user, account, profile }) => {
        if (user?.id) {
          // Auth.js also signs a Google visitor in to whatever account their old
          // cookie names, even a revoked one. Null refuses and clears the cookie.
          if (account?.provider === 'google') {
            const [owner] = await db
              .select({
                email: users.email,
                emailVerified: users.emailVerified,
                passwordHash: users.passwordHash,
              })
              .from(accounts)
              .innerJoin(users, eq(users.id, accounts.userId))
              .where(
                and(
                  eq(accounts.provider, 'google'),
                  eq(accounts.providerAccountId, account.providerAccountId),
                  eq(users.id, user.id),
                ),
              )
              .limit(1);
            if (!owner || !googleMayOpen(owner, profile?.email)) return null;
          }
          token.sub = user.id;
          if (user.role && typeof user.sessionVersion === 'number') {
            token.role = user.role;
            token.sessionVersion = user.sessionVersion;
            return token;
          }
          const [dbUser] = await db
            .select({
              role: users.role,
              sessionVersion: users.sessionVersion,
            })
            .from(users)
            .where(eq(users.id, user.id))
            .limit(1);
          if (!dbUser) return null;
          token.role = dbUser.role;
          token.sessionVersion = dbUser.sessionVersion;
          return token;
        }

        if (!token.sub) return token;

        // Validate session_version on active tokens so password resets revoke sessions.
        const [dbUser] = await db
          .select({
            role: users.role,
            sessionVersion: users.sessionVersion,
          })
          .from(users)
          .where(eq(users.id, token.sub))
          .limit(1);

        if (!dbUser) {
          return null;
        }
        if (
          typeof token.sessionVersion !== 'number' ||
          !Number.isFinite(token.sessionVersion) ||
          dbUser.sessionVersion !== token.sessionVersion
        ) {
          return null;
        }

        token.role = dbUser.role;
        token.sessionVersion = dbUser.sessionVersion;
        return token;
      },
    },
    events: {
      // Fires once when the adapter inserts a brand-new user row.
      // runPostUserCreated persists locale, sends welcome email, and calls
      // autoAcceptPendingInvitation (only when emailVerified != null).
      async createUser({ user }) {
        await runPostUserCreated({
          id: user.id,
          email: user.email,
          emailVerified:
            (user as { emailVerified?: Date | null }).emailVerified ?? null,
        });
      },
      // Auth.js inserts Google users with emailVerified = null. The signIn
      // callback already required Google's verified flag, so record it here.
      async linkAccount({ user, account, profile }) {
        if (account.provider !== 'google' || !user.id) return;
        await settleGoogleLink({
          userId: user.id,
          providerAccountId: account.providerAccountId,
          googleEmail: profile.email,
        });
      },
    },
  };
}

export const { auth, handlers, signIn, signOut } = NextAuth(async () =>
  buildDynamicAuthConfig(),
);

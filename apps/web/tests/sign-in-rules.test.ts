/** Who may sign in with Google or a magic link, against a real database. */
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';

vi.mock('next-auth', () => ({
  default: vi.fn(() => ({
    auth: vi.fn(),
    handlers: {},
    signIn: vi.fn(),
    signOut: vi.fn(),
  })),
}));
vi.mock('@auth/drizzle-adapter', () => ({ DrizzleAdapter: vi.fn(() => ({})) }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined }),
}));
const sendAuthMagicLinkEmail = vi.hoisted(() => vi.fn(async (_opts: unknown) => {}));
vi.mock('@reeltor/storage-notify', () => ({ sendAuthMagicLinkEmail }));
const limited = vi.hoisted(() => ({ keys: [] as string[], block: '' }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async (key: string) => {
    limited.keys.push(key);
    return { allowed: key !== limited.block, count: 1, retryAfter: 0 };
  },
  clientIpFromHeaders: () => '203.0.113.10',
}));

import NextAuth, { type NextAuthConfig } from 'next-auth';
import { accounts, db, users } from '@reeltor/db';
import {
  allowMagicLinkRequest,
  authorizeCredentials,
  markGoogleEmailVerified,
  sendMagicLink,
  settleGoogleLink,
  verifyGoogleOAuthSignIn,
} from '@/auth';

async function seedUser(over: Partial<typeof users.$inferInsert> = {}) {
  const [user] = await db
    .insert(users)
    .values({ email: `${randomUUID()}@example.test`, ...over })
    .returning();
  return user!;
}

afterEach(async () => {
  sendAuthMagicLinkEmail.mockClear();
  limited.keys = [];
  limited.block = '';
  await db.delete(users);
});

const google = (email: string, providerAccountId: string) =>
  verifyGoogleOAuthSignIn({
    email,
    emailVerifiedByProvider: true,
    providerAccountId,
    registrationMode: 'open',
  });

describe('Google sign-in', () => {
  it('lets a linked account back in even when the address was never marked verified', async () => {
    const user = await seedUser({ emailVerified: null });
    await db.insert(accounts).values({
      userId: user.id,
      type: 'oauth',
      provider: 'google',
      providerAccountId: 'g-1',
    });
    await expect(google(user.email, 'g-1')).resolves.toBe(true);
    const [after] = await db.select().from(users).where(eq(users.id, user.id));
    expect(after!.emailVerified).toBeInstanceOf(Date);
    // Someone else's Google account is still refused on an unverified row.
    await db.update(users).set({ emailVerified: null }).where(eq(users.id, user.id));
    await expect(google(user.email, 'g-2')).resolves.toBe(false);
  });

  it('refuses a Google account that is linked to someone with another address', async () => {
    const victim = await seedUser();
    await db.insert(accounts).values({
      userId: victim.id,
      type: 'oauth',
      provider: 'google',
      providerAccountId: 'g-attacker',
    });
    // Created by Google alone before v1.5; the Google address changed since.
    await expect(google('renamed@example.test', 'g-attacker')).resolves.toBe(true);
    await db.update(users).set({ emailVerified: new Date() }).where(eq(users.id, victim.id));
    await expect(google('attacker@example.test', 'g-attacker')).resolves.toMatch(
      'error=GoogleAddressChanged',
    );
  });

  it('gives no session for the account an old cookie names', async () => {
    const owner = await seedUser({ emailVerified: new Date() });
    const other = await seedUser();
    await db.insert(accounts).values(
      [owner, other].map((user, i) => ({
        userId: user.id,
        type: 'oauth' as const,
        provider: 'google',
        providerAccountId: `g-4${i || ''}`,
      })),
    );
    const build = vi.mocked(NextAuth).mock.calls[0]![0] as (req: undefined) => Promise<NextAuthConfig>;
    const config = await build(undefined);
    const signIn = (email: string, user = owner, providerAccountId = 'g-4') =>
      config.callbacks!.jwt!({
        token: {},
        user,
        account: { provider: 'google', type: 'oidc', providerAccountId },
        profile: { email },
      });
    await expect(signIn('attacker@example.test')).resolves.toBeNull();
    await expect(signIn(owner.email)).resolves.toMatchObject({ sub: owner.id });
    // An account Google created before v1.5 opens only with its own Google id.
    await db.update(users).set({ emailVerified: null }).where(eq(users.id, other.id));
    await expect(signIn('stranger@example.test', other, 'g-9')).resolves.toBeNull();
    await expect(signIn('renamed@example.test', other, 'g-41')).resolves.toMatchObject({
      sub: other.id,
    });
  });

  it('undoes a link made while signed in under another address', async () => {
    const user = await seedUser();
    const link = async (googleEmail: string) => {
      await db.insert(accounts).values({
        userId: user.id,
        type: 'oauth',
        provider: 'google',
        providerAccountId: 'g-3',
      });
      await settleGoogleLink({ userId: user.id, providerAccountId: 'g-3', googleEmail });
      return (await db.select().from(accounts)).length;
    };
    expect(await link('attacker@example.test')).toBe(0);
    expect(await link(user.email)).toBe(1);
  });

  it('marks only the address Google vouched for', async () => {
    const user = await seedUser({ emailVerified: null });
    await markGoogleEmailVerified(user.id, 'other@example.test');
    const read = async () =>
      (await db.select().from(users).where(eq(users.id, user.id)))[0]!.emailVerified;
    expect(await read()).toBeNull();
    await markGoogleEmailVerified(user.id, user.email.toUpperCase());
    expect(await read()).toBeInstanceOf(Date);
  });
});

describe('magic link', () => {
  const ask = (email: string) => allowMagicLinkRequest({ email, registrationMode: 'invite' });

  it('sends unknown and over-limit addresses to the page known ones see', async () => {
    const user = await seedUser();
    await expect(ask(user.email)).resolves.toBe(true);
    const page = '/api/auth/verify-request?provider=resend&type=email';
    await expect(ask('nobody@example.test')).resolves.toBe(page);
    limited.block = `auth:magic:email:${user.email}`;
    await expect(ask(user.email.toUpperCase())).resolves.toBe(page);
  });

  it('neither waits for the mail server nor passes on its error', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const send = () => sendMagicLink({ identifier: 'a@example.test', url: 'https://example.test' });
    sendAuthMagicLinkEmail.mockReturnValueOnce(new Promise(() => {}));
    await expect(send()).resolves.toBeUndefined();
    sendAuthMagicLinkEmail.mockRejectedValueOnce(new Error('mail server down'));
    await expect(send()).resolves.toBeUndefined();
    await vi.waitFor(() => expect(log).toHaveBeenCalled());
    log.mockRestore();
  });
});

describe('password attempts', () => {
  it('are limited per visitor, so a stranger cannot use up the owner’s tries', async () => {
    const user = await seedUser();
    await authorizeCredentials(
      { email: user.email, password: 'wrong-password' },
      new Request('https://example.test'),
    );
    expect(limited.keys.filter((key) => key.includes(user.email))).toEqual([
      `auth:login:203.0.113.10:${user.email}`,
    ]);
  });
});

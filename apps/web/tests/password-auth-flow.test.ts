/**
 * Password auth against a real database. The unit tests mock `db`, which hid a
 * query that postgres-js rejects.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async () => ({ allowed: true, count: 1, retryAfter: 0 }),
  clientIpFromHeaders: () => '203.0.113.10',
}));
vi.mock('@/lib/post-user-created', () => ({ runPostUserCreated: vi.fn(async () => {}) }));
const registrationMode = vi.hoisted(() => ({ value: 'open' }));
vi.mock('@/lib/instance-config', () => ({
  getRegistrationMode: async () => registrationMode.value,
  parseRegistrationMode: () => registrationMode.value,
}));

import {
  accounts,
  createOrganization,
  createRegistrationInvite,
  db,
  hashPassword,
  inviteToOrganization,
  organizations,
  registrationInvites,
  users,
} from '@reeltor/db';
import {
  authorizeCredentials,
  discardUnverifiedLogins,
  LOGIN_LOCKOUT_MS,
  MAX_FAILED_LOGIN_ATTEMPTS,
  verifyMagicLinkSignIn,
} from '@/auth';
import { POST as register } from '@/app/api/auth/register/route';

const PASSWORD = 'CorrectHorseBattery99!';

async function seedUser(over: Partial<typeof users.$inferInsert> = {}) {
  const [user] = await db
    .insert(users)
    .values({
      email: `${randomUUID()}@example.test`,
      passwordHash: await hashPassword(PASSWORD),
      ...over,
    })
    .returning();
  return user!;
}

async function reload(id: string) {
  const [user] = await db.select().from(users).where(eq(users.id, id));
  return user!;
}

function registerReq(body: Record<string, unknown>) {
  return register(
    new Request('http://localhost:3000/api/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: PASSWORD, ...body }),
    }),
  );
}

beforeEach(async () => {
  registrationMode.value = 'open';
  await db.delete(registrationInvites);
  await db.delete(organizations);
  await db.delete(users);
});
afterEach(async () => {
  await db.delete(registrationInvites);
  await db.delete(organizations);
  await db.delete(users);
});

describe('authorizeCredentials lockout', () => {
  it('counts wrong passwords, locks the account, then restarts after the lock expires', async () => {
    const user = await seedUser();
    for (let i = 1; i <= MAX_FAILED_LOGIN_ATTEMPTS; i += 1) {
      await expect(
        authorizeCredentials({ email: user.email, password: 'wrong-password' }),
      ).resolves.toBeNull();
      expect((await reload(user.id)).failedLoginAttempts).toBe(i);
    }
    const locked = await reload(user.id);
    const remaining = locked.lockedUntil!.getTime() - Date.now();
    expect(remaining).toBeGreaterThan(LOGIN_LOCKOUT_MS - 60_000);
    expect(remaining).toBeLessThanOrEqual(LOGIN_LOCKOUT_MS);

    // Locked: even the right password is refused.
    await expect(
      authorizeCredentials({ email: user.email, password: PASSWORD }),
    ).resolves.toBeNull();

    await db
      .update(users)
      .set({ lockedUntil: new Date(Date.now() - 1000) })
      .where(eq(users.id, user.id));
    await authorizeCredentials({ email: user.email, password: 'wrong-password' });
    expect(await reload(user.id)).toMatchObject({ failedLoginAttempts: 1, lockedUntil: null });

    await expect(
      authorizeCredentials({ email: user.email, password: PASSWORD }),
    ).resolves.toMatchObject({ id: user.id });
    expect((await reload(user.id)).failedLoginAttempts).toBe(0);
  });
});

describe('discardUnverifiedLogins', () => {
  it('drops a password set before the mailbox was proven, and revokes its sessions', async () => {
    const squatted = await seedUser({ emailVerified: null });
    // Linked by whoever registered the address, while signed in to it.
    await db.insert(accounts).values({
      userId: squatted.id,
      type: 'oauth',
      provider: 'google',
      providerAccountId: 'squatter',
    });
    await discardUnverifiedLogins(squatted.email.toUpperCase());
    expect(await db.select().from(accounts)).toHaveLength(0);
    expect(await reload(squatted.id)).toMatchObject({
      passwordHash: null,
      sessionVersion: squatted.sessionVersion + 1,
    });
    await expect(
      authorizeCredentials({ email: squatted.email, password: PASSWORD }),
    ).resolves.toBeNull();
  });

  it('leaves verified accounts alone', async () => {
    const verified = await seedUser({ emailVerified: new Date() });
    await discardUnverifiedLogins(verified.email);
    expect(await reload(verified.id)).toMatchObject({
      passwordHash: verified.passwordHash,
      sessionVersion: verified.sessionVersion,
    });
  });
});

describe('self-registration before first-run setup', () => {
  it('is refused, so a member cannot close /setup before an admin exists', async () => {
    const res = await registerReq({ email: 'first@example.test' });
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ error: 'setup_required' });
    await expect(
      verifyMagicLinkSignIn({ email: 'first@example.test', registrationMode: 'open' }),
    ).resolves.toBe(false);
    expect(await db.select().from(users)).toHaveLength(0);
  });

  it('works once a user exists', async () => {
    await seedUser({ role: 'admin', emailVerified: new Date() });
    expect((await registerReq({ email: 'second@example.test' })).status).toBe(201);
    await expect(
      verifyMagicLinkSignIn({ email: 'third@example.test', registrationMode: 'open' }),
    ).resolves.toBe(true);
  });
});

describe('invite-only registration', () => {
  it('does not reveal existing emails without a valid invite', async () => {
    registrationMode.value = 'invite';
    const existing = await seedUser({ emailVerified: new Date() });
    for (const email of [existing.email, 'nobody@example.test']) {
      const res = await registerReq({ email, inviteCode: 'made-up-code' });
      expect(res.status).toBe(403);
      await expect(res.json()).resolves.toMatchObject({ error: 'invalid_invite' });
    }
  });

  it('keeps the invite usable when the email is already registered', async () => {
    registrationMode.value = 'invite';
    const existing = await seedUser({ emailVerified: new Date() });
    const invite = await createRegistrationInvite();
    const taken = await registerReq({ email: existing.email, inviteCode: invite.code });
    expect(taken.status).toBe(409);
    const ok = await registerReq({ email: 'new@example.test', inviteCode: invite.code });
    expect(ok.status).toBe(201);
  });

  it('lets a team join link stand in for the invite code, for the invited email only', async () => {
    registrationMode.value = 'invite';
    const owner = await seedUser({ emailVerified: new Date() });
    const { org } = await createOrganization({ ownerUserId: owner.id, name: 'Casa Norte' });
    const { token } = await inviteToOrganization({
      orgId: org.id,
      email: 'agent@example.test',
      role: 'agent',
      invitedByUserId: owner.id,
    });
    const other = await registerReq({ email: 'other@example.test', teamInvite: token });
    expect(other.status).toBe(403);
    const bogus = await registerReq({ email: 'agent@example.test', teamInvite: 'made-up' });
    expect(bogus.status).toBe(403);

    registrationMode.value = 'closed';
    expect((await registerReq({ email: 'agent@example.test', teamInvite: token })).status).toBe(403);

    registrationMode.value = 'invite';
    const ok = await registerReq({ email: 'Agent@example.test', teamInvite: token });
    expect(ok.status).toBe(201);
    await expect(ok.json()).resolves.toMatchObject({ user: { role: 'member' } });
  });
});

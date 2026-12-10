import { describe, expect, it } from 'vitest';
import {
  bootstrapFirstAdmin,
  completeInitialSetup,
  consumeRegistrationInvite,
  createRegistrationInvite,
  RegistrationInviteError,
  resetUserPassword,
  SetupAlreadyCompletedError,
} from './admin-bootstrap';
import { PasswordPolicyError, verifyPassword } from './password';
import { registrationInvites, users } from './schema';

interface FakeUserRow {
  id: string;
  email: string;
  name: string | null;
  brandName: string | null;
  locale: string | null;
  role: 'admin' | 'member';
  emailVerified: Date | null;
  passwordHash: string | null;
  passwordUpdatedAt: Date | null;
  sessionVersion: number;
  failedLoginAttempts: number;
  lockedUntil: Date | null;
}

interface FakeInviteRow {
  id: string;
  code: string;
  email: string | null;
  role: 'admin' | 'member';
  createdBy: string | null;
  usedBy: string | null;
  usedAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
}

function extractStrings(node: unknown, out: string[] = []): string[] {
  if (!node || typeof node !== 'object') return out;
  const obj = node as { value?: unknown; queryChunks?: unknown[] };
  if (typeof obj.value === 'string') out.push(obj.value);
  if (Array.isArray(obj.queryChunks)) {
    for (const c of obj.queryChunks) extractStrings(c, out);
  }
  return out;
}

function createFakeAuthDb() {
  const userRows: FakeUserRow[] = [];
  const inviteRows: FakeInviteRow[] = [];
  let lockAcquiredCount = 0;
  let idSeq = 1;

  const makeExecutor = () => ({
    execute: async () => {
      lockAcquiredCount += 1;
      return [];
    },
    select: (fields?: Record<string, unknown>) => ({
      from: (table: unknown) => {
        const isCount = Boolean(fields && 'count' in fields);
        const query = {
          where: (cond: unknown) => ({
            limit: async () => {
              const vals = extractStrings(cond);
              if (table === users) {
                const email = vals[0];
                const found = userRows.find((u) => u.email === email || u.id === email);
                return found ? [found] : [];
              }
              if (table === registrationInvites) {
                const code = vals[0];
                const found = inviteRows.find((inv) => inv.code === code);
                return found ? [found] : [];
              }
              return [];
            },
          }),
          then: (resolve: (value: unknown) => void) => {
            if (isCount && table === users) {
              resolve([{ count: userRows.length }]);
            } else if (table === users) {
              resolve([...userRows]);
            } else {
              resolve([...inviteRows]);
            }
          },
        };
        return query;
      },
    }),
    insert: (table: unknown) => ({
      values: (vals: Record<string, unknown>) => ({
        returning: async () => {
          if (table === users) {
            const row: FakeUserRow = {
              id: `00000000-0000-4000-8000-${String(idSeq++).padStart(12, '0')}`,
              email: String(vals.email),
              name: (vals.name as string | null) ?? null,
              brandName: (vals.brandName as string | null) ?? null,
              locale: (vals.locale as string | null) ?? null,
              role: (vals.role as 'admin' | 'member') ?? 'member',
              emailVerified: (vals.emailVerified as Date | null) ?? null,
              passwordHash: (vals.passwordHash as string | null) ?? null,
              passwordUpdatedAt: (vals.passwordUpdatedAt as Date | null) ?? null,
              sessionVersion: Number(vals.sessionVersion ?? 1),
              failedLoginAttempts: 0,
              lockedUntil: null,
            };
            userRows.push(row);
            return [row];
          }
          if (table === registrationInvites) {
            const row: FakeInviteRow = {
              id: `10000000-0000-4000-8000-${String(idSeq++).padStart(12, '0')}`,
              code: String(vals.code),
              email: (vals.email as string | null) ?? null,
              role: (vals.role as 'admin' | 'member') ?? 'member',
              createdBy: (vals.createdBy as string | null) ?? null,
              usedBy: null,
              usedAt: null,
              expiresAt: (vals.expiresAt as Date | null) ?? null,
              createdAt: new Date(),
            };
            inviteRows.push(row);
            return [row];
          }
          return [];
        },
      }),
    }),
    update: (table: unknown) => ({
      set: (patch: Record<string, unknown>) => ({
        where: (cond: unknown) => {
          const vals = extractStrings(cond);
          const apply = () => {
            if (table === users) {
              const target = userRows.find(
                (u) => vals.includes(u.id) || vals.includes(u.email),
              );
              if (!target) return [];
              if (patch.passwordHash !== undefined) {
                target.passwordHash = patch.passwordHash as string;
              }
              if (patch.passwordUpdatedAt !== undefined) {
                target.passwordUpdatedAt = patch.passwordUpdatedAt as Date;
              }
              if (patch.role !== undefined) {
                target.role = patch.role as 'admin' | 'member';
              }
              if (patch.sessionVersion !== undefined) {
                target.sessionVersion += 1;
              }
              if (patch.failedLoginAttempts !== undefined) {
                target.failedLoginAttempts = patch.failedLoginAttempts as number;
              }
              if (patch.lockedUntil !== undefined) {
                target.lockedUntil = patch.lockedUntil as Date | null;
              }
              return [target];
            }
            if (table === registrationInvites) {
              const target = inviteRows.find(
                (inv) => vals.includes(inv.id) && inv.usedAt === null,
              );
              if (!target) return [];
              target.usedBy = patch.usedBy as string;
              target.usedAt = patch.usedAt as Date;
              return [target];
            }
            return [];
          };
          return {
            returning: async () => apply(),
            then: (resolve: (value: unknown) => void) => resolve(apply()),
          };
        },
      }),
    }),
  });

  const fakeDb = {
    ...makeExecutor(),
    transaction: async <T>(fn: (tx: ReturnType<typeof makeExecutor>) => Promise<T>) =>
      fn(makeExecutor()),
  };

  return {
    db: fakeDb as unknown as Parameters<typeof completeInitialSetup>[1],
    userRows,
    inviteRows,
    getLockCount: () => lockAcquiredCount,
  };
}

describe('bootstrapFirstAdmin', () => {
  it('skips cleanly when ADMIN_EMAIL or ADMIN_PASSWORD is unset', async () => {
    const fake = createFakeAuthDb();
    const res = await bootstrapFirstAdmin({ db: fake.db, env: {} });
    expect(res).toEqual({ status: 'skipped', reason: 'env_unset' });
    expect(fake.userRows).toHaveLength(0);
  });

  it('creates an admin idempotently and does not overwrite existing password by default', async () => {
    const fake = createFakeAuthDb();
    const first = await bootstrapFirstAdmin({
      db: fake.db,
      env: {
        ADMIN_EMAIL: 'Admin@Brokerage.Test',
        ADMIN_PASSWORD: 'Strong-Bootstrap-Pass-2026!',
      },
    });
    expect(first.status).toBe('created');
    expect(fake.getLockCount()).toBe(1);
    expect(fake.userRows).toHaveLength(1);
    expect(fake.userRows[0]?.email).toBe('admin@brokerage.test');
    expect(fake.userRows[0]?.role).toBe('admin');
    expect(fake.userRows[0]?.emailVerified).toBeInstanceOf(Date);

    // Second call with a DIFFERENT password must NOT overwrite the existing admin password
    const second = await bootstrapFirstAdmin({
      db: fake.db,
      env: {
        ADMIN_EMAIL: 'admin@brokerage.test',
        ADMIN_PASSWORD: 'Different-Password-9999!',
      },
    });
    expect(second.status).toBe('already_exists');
    await expect(
      verifyPassword('Strong-Bootstrap-Pass-2026!', fake.userRows[0]!.passwordHash!),
    ).resolves.toBe(true);
    await expect(
      verifyPassword('Different-Password-9999!', fake.userRows[0]!.passwordHash!),
    ).resolves.toBe(false);
  });

  it('rejects weak ADMIN_PASSWORD per password policy', async () => {
    const fake = createFakeAuthDb();
    await expect(
      bootstrapFirstAdmin({
        db: fake.db,
        env: { ADMIN_EMAIL: 'admin@test.local', ADMIN_PASSWORD: 'password1234' },
      }),
    ).rejects.toThrow(PasswordPolicyError);
  });
});

describe('completeInitialSetup & resetUserPassword', () => {
  it('creates first admin behind advisory lock and rejects once any user exists', async () => {
    const fake = createFakeAuthDb();
    const created = await completeInitialSetup(
      {
        email: 'founder@agency.test',
        password: 'Founder-Secret-Pass-2026!',
        name: 'Founder',
      },
      fake.db,
    );
    expect(created.role).toBe('admin');
    expect(created.emailVerified).toBeInstanceOf(Date);
    expect(fake.getLockCount()).toBe(1);

    await expect(
      completeInitialSetup(
        {
          email: 'second@agency.test',
          password: 'Second-Secret-Pass-2026!',
        },
        fake.db,
      ),
    ).rejects.toThrow(SetupAlreadyCompletedError);
  });

  it('resetUserPassword updates hash and bumps sessionVersion', async () => {
    const fake = createFakeAuthDb();
    await completeInitialSetup(
      {
        email: 'owner@agency.test',
        password: 'Initial-Secret-Pass-2026!',
      },
      fake.db,
    );
    expect(fake.userRows[0]?.sessionVersion).toBe(1);

    const res = await resetUserPassword(
      {
        email: 'owner@agency.test',
        password: 'Rotated-Secret-Pass-2026!',
      },
      fake.db,
    );
    expect(res.sessionVersion).toBe(2);
    await expect(
      verifyPassword('Rotated-Secret-Pass-2026!', fake.userRows[0]!.passwordHash!),
    ).resolves.toBe(true);
  });
});

describe('registration invites', () => {
  it('consumes a valid invite once and rejects reuse, expiry, or email mismatch', async () => {
    const fake = createFakeAuthDb();
    const invite = await createRegistrationInvite(
      {
        email: 'agent@agency.test',
        role: 'member',
        expiresInHours: 24,
      },
      fake.db,
    );

    // Wrong email rejected
    await expect(
      consumeRegistrationInvite(
        { code: invite.code, email: 'other@agency.test', userId: 'u-1' },
        fake.db as never,
      ),
    ).rejects.toThrow(RegistrationInviteError);

    // Matching email succeeds
    const consumed = await consumeRegistrationInvite(
      { code: invite.code, email: 'AGENT@agency.test', userId: 'u-1' },
      fake.db as never,
    );
    expect(consumed.usedBy).toBe('u-1');

    // Reuse rejected
    await expect(
      consumeRegistrationInvite(
        { code: invite.code, email: 'agent@agency.test', userId: 'u-2' },
        fake.db as never,
      ),
    ).rejects.toThrow(RegistrationInviteError);

    // Expired invite rejected
    const expired = await createRegistrationInvite({ role: 'member' }, fake.db);
    fake.inviteRows[fake.inviteRows.length - 1]!.expiresAt = new Date(Date.now() - 1000);
    await expect(
      consumeRegistrationInvite(
        { code: expired.code, email: 'late@agency.test', userId: 'u-3' },
        fake.db as never,
      ),
    ).rejects.toThrow(RegistrationInviteError);
  });
});

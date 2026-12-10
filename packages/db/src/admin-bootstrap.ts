import { randomBytes } from 'node:crypto';
import { and, desc, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { db as defaultDb } from './client';
import {
  registrationInvites,
  users,
  type RegistrationInvite,
  type User,
} from './schema';
import { assertValidPassword, hashPassword } from './password';

/** Stable 32-bit advisory lock key for first-admin bootstrap & /api/setup. */
export const SETUP_ADVISORY_LOCK_KEY = 728194623;

const EMAIL_RE = /^[^\s@]+@([^\s@]+\.[^\s@]+|localhost)$/;

export function normalizeEmail(email: string): string {
  const normalized = email.trim().toLowerCase();
  if (!EMAIL_RE.test(normalized)) {
    throw new Error(`Invalid email address: "${email}"`);
  }
  return normalized;
}

export class SetupAlreadyCompletedError extends Error {
  constructor() {
    super('Initial instance setup has already been completed.');
    this.name = 'SetupAlreadyCompletedError';
  }
}

export class RegistrationInviteError extends Error {
  readonly code: 'invalid_invite' | 'invite_expired' | 'invite_used' | 'invite_email_mismatch';

  constructor(
    code: 'invalid_invite' | 'invite_expired' | 'invite_used' | 'invite_email_mismatch',
    message: string,
  ) {
    super(message);
    this.name = 'RegistrationInviteError';
    this.code = code;
  }
}

export interface BootstrapFirstAdminOptions {
  email?: string;
  password?: string;
  name?: string;
  /** Explicitly allow overwriting an existing admin's password. Defaults to false. */
  overwritePassword?: boolean;
  db?: typeof defaultDb;
  env?: Record<string, string | undefined>;
}

export type BootstrapFirstAdminResult =
  | { status: 'skipped'; reason: 'env_unset' }
  | { status: 'already_exists'; userId: string; email: string }
  | { status: 'password_updated'; userId: string; email: string }
  | { status: 'created'; userId: string; email: string };

/**
 * Idempotent boot-time admin bootstrap reading `ADMIN_EMAIL` + `ADMIN_PASSWORD`.
 *  - Creates the admin if no user with that email exists.
 *  - Never overwrites an existing admin's password unless `overwritePassword: true`.
 *  - Serialized with `pg_advisory_xact_lock` so concurrent container boots cannot race.
 */
export async function bootstrapFirstAdmin(
  opts: BootstrapFirstAdminOptions = {},
): Promise<BootstrapFirstAdminResult> {
  const envSource = opts.env ?? process.env;
  const rawEmail = (opts.email ?? envSource.ADMIN_EMAIL ?? '').trim();
  const rawPassword = opts.password ?? envSource.ADMIN_PASSWORD ?? '';

  if (!rawEmail || !rawPassword) {
    return { status: 'skipped', reason: 'env_unset' };
  }

  const email = normalizeEmail(rawEmail);
  assertValidPassword(rawPassword);

  const database = opts.db ?? defaultDb;
  const passwordHash = await hashPassword(rawPassword);

  return database.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${SETUP_ADVISORY_LOCK_KEY})`);

    const [existing] = await tx
      .select()
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    if (existing) {
      if (!opts.overwritePassword) {
        return {
          status: 'already_exists',
          userId: existing.id,
          email: existing.email,
        };
      }
      const now = new Date();
      await tx
        .update(users)
        .set({
          role: 'admin',
          passwordHash,
          passwordUpdatedAt: now,
          emailVerified: existing.emailVerified ?? now,
          sessionVersion: sql`${users.sessionVersion} + 1`,
          failedLoginAttempts: 0,
          lockedUntil: null,
        })
        .where(eq(users.id, existing.id));
      return {
        status: 'password_updated',
        userId: existing.id,
        email: existing.email,
      };
    }

    const now = new Date();
    const [created] = await tx
      .insert(users)
      .values({
        email,
        name: opts.name?.trim() || null,
        role: 'admin',
        emailVerified: now,
        passwordHash,
        passwordUpdatedAt: now,
        sessionVersion: 1,
      })
      .returning();

    if (!created) {
      throw new Error('Failed to create bootstrap admin user');
    }

    return {
      status: 'created',
      userId: created.id,
      email: created.email,
    };
  });
}

/** Returns true iff `SELECT count(*) FROM users` is 0. */
export async function needsInitialSetup(
  database: typeof defaultDb = defaultDb,
): Promise<boolean> {
  const [row] = await database
    .select({ count: sql<number>`count(*)::int` })
    .from(users);
  return (row?.count ?? 0) === 0;
}

export interface CompleteInitialSetupInput {
  email: string;
  password: string;
  name?: string | null;
  brandName?: string | null;
  locale?: string | null;
}

/**
 * Atomic first-admin creation behind `pg_advisory_xact_lock`.
 * Throws `SetupAlreadyCompletedError` if ANY user already exists.
 */
export async function completeInitialSetup(
  input: CompleteInitialSetupInput,
  database: typeof defaultDb = defaultDb,
): Promise<User> {
  const email = normalizeEmail(input.email);
  assertValidPassword(input.password);
  const passwordHash = await hashPassword(input.password);

  return database.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${SETUP_ADVISORY_LOCK_KEY})`);

    const [row] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(users);
    if ((row?.count ?? 0) > 0) {
      throw new SetupAlreadyCompletedError();
    }

    const now = new Date();
    const [created] = await tx
      .insert(users)
      .values({
        email,
        name: input.name?.trim() || null,
        brandName: input.brandName?.trim() || null,
        locale: input.locale ?? null,
        role: 'admin',
        emailVerified: now,
        passwordHash,
        passwordUpdatedAt: now,
        sessionVersion: 1,
      })
      .returning();

    if (!created) {
      throw new Error('Failed to create initial admin user');
    }
    return created;
  });
}

export interface CreateAdminUserInput {
  email: string;
  password: string;
  name?: string | null;
  role?: 'admin' | 'member';
}

/** CLI helper: create a user with password auth and verified email. */
export async function createPasswordUser(
  input: CreateAdminUserInput,
  database: typeof defaultDb = defaultDb,
): Promise<User> {
  const email = normalizeEmail(input.email);
  assertValidPassword(input.password);
  const passwordHash = await hashPassword(input.password);
  const now = new Date();

  const [created] = await database
    .insert(users)
    .values({
      email,
      name: input.name?.trim() || null,
      role: input.role ?? 'admin',
      emailVerified: now,
      passwordHash,
      passwordUpdatedAt: now,
      sessionVersion: 1,
    })
    .returning();

  if (!created) {
    throw new Error('Failed to create user');
  }
  return created;
}

export interface ResetUserPasswordInput {
  email: string;
  password: string;
}

export interface ResetUserPasswordResult {
  userId: string;
  email: string;
  sessionVersion: number;
}

/**
 * Reset a user's password and bump `session_version` to invalidate all active JWT sessions.
 */
export async function resetUserPassword(
  input: ResetUserPasswordInput,
  database: typeof defaultDb = defaultDb,
): Promise<ResetUserPasswordResult> {
  const email = normalizeEmail(input.email);
  assertValidPassword(input.password);
  const passwordHash = await hashPassword(input.password);
  const now = new Date();

  const [updated] = await database
    .update(users)
    .set({
      passwordHash,
      passwordUpdatedAt: now,
      sessionVersion: sql`${users.sessionVersion} + 1`,
      failedLoginAttempts: 0,
      lockedUntil: null,
    })
    .where(eq(users.email, email))
    .returning({
      id: users.id,
      email: users.email,
      sessionVersion: users.sessionVersion,
    });

  if (!updated) {
    throw new Error(`No user found with email ${email}`);
  }

  return {
    userId: updated.id,
    email: updated.email,
    sessionVersion: updated.sessionVersion,
  };
}

export interface CreateRegistrationInviteInput {
  email?: string | null;
  role?: 'admin' | 'member';
  createdBy?: string | null;
  /** Hours until expiration. Defaults to 7 days (168h). Pass null for no expiry. */
  expiresInHours?: number | null;
}

export async function createRegistrationInvite(
  input: CreateRegistrationInviteInput = {},
  database: typeof defaultDb = defaultDb,
): Promise<RegistrationInvite> {
  const email = input.email?.trim() ? normalizeEmail(input.email) : null;
  const role: 'admin' | 'member' = input.role === 'admin' ? 'admin' : 'member';
  const code = randomBytes(18).toString('base64url');
  const expiresHours =
    input.expiresInHours === undefined ? 24 * 7 : input.expiresInHours;
  const expiresAt =
    expiresHours === null
      ? null
      : new Date(Date.now() + Math.max(1, expiresHours) * 60 * 60 * 1000);

  const [invite] = await database
    .insert(registrationInvites)
    .values({
      code,
      email,
      role,
      createdBy: input.createdBy ?? null,
      expiresAt,
    })
    .returning();

  if (!invite) {
    throw new Error('Failed to create registration invite');
  }
  return invite;
}

export async function listRegistrationInvites(
  database: typeof defaultDb = defaultDb,
): Promise<RegistrationInvite[]> {
  return database
    .select()
    .from(registrationInvites)
    .orderBy(desc(registrationInvites.createdAt))
    .limit(200);
}

export async function deleteRegistrationInvite(
  inviteId: string,
  database: typeof defaultDb = defaultDb,
): Promise<boolean> {
  const deleted = await database
    .delete(registrationInvites)
    .where(eq(registrationInvites.id, inviteId))
    .returning({ id: registrationInvites.id });
  return deleted.length > 0;
}

type DbExecutor = Pick<typeof defaultDb, 'select' | 'update'>;

/**
 * Validate and atomically consume a registration invite code inside a transaction.
 */
export async function consumeRegistrationInvite(
  input: {
    code: string;
    email: string;
    userId: string;
  },
  executor: DbExecutor = defaultDb,
): Promise<RegistrationInvite> {
  const trimmedCode = input.code.trim();
  const normalizedEmail = normalizeEmail(input.email);
  if (!trimmedCode) {
    throw new RegistrationInviteError('invalid_invite', 'Invite code is required.');
  }

  const [invite] = await executor
    .select()
    .from(registrationInvites)
    .where(eq(registrationInvites.code, trimmedCode))
    .limit(1);

  if (!invite) {
    throw new RegistrationInviteError('invalid_invite', 'Invite code is invalid.');
  }
  if (invite.usedAt !== null) {
    throw new RegistrationInviteError('invite_used', 'Invite code has already been used.');
  }
  const now = new Date();
  if (invite.expiresAt !== null && invite.expiresAt <= now) {
    throw new RegistrationInviteError('invite_expired', 'Invite code has expired.');
  }
  if (invite.email && invite.email.toLowerCase() !== normalizedEmail) {
    throw new RegistrationInviteError(
      'invite_email_mismatch',
      'Invite code is restricted to a different email address.',
    );
  }

  const [consumed] = await executor
    .update(registrationInvites)
    .set({
      usedBy: input.userId,
      usedAt: now,
    })
    .where(
      and(
        eq(registrationInvites.id, invite.id),
        isNull(registrationInvites.usedAt),
        or(isNull(registrationInvites.expiresAt), gt(registrationInvites.expiresAt, now)),
      ),
    )
    .returning();

  if (!consumed) {
    throw new RegistrationInviteError('invite_used', 'Invite code has already been used.');
  }
  return consumed;
}

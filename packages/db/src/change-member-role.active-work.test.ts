/**
 * ROLE-01 Agent→Viewer active-work guard.
 *
 * Runs against an explicit dedicated disposable Postgres database bootstrapped
 * through the schema push used by the package test environment, then drops it.
 * Scope + concurrency assertions must not share mutable fixture state with
 * other package suites.
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import * as schema from './schema';
import {
  changeMemberRole,
  hasActiveSpendProducingTeamWork,
  OrgError,
} from './org';
import { reassignListing } from './reassign';
import { lockWorkspaceTransition } from './workspace-scope';

const ADMIN_URL =
  process.env.ROLE01_ADMIN_DATABASE_URL ??
  'postgres://reeltor:reeltor@localhost:5433/postgres';
const DISPOSABLE_DB = `reeltor_role01_active_work_${process.pid}_test`;
const execFileP = promisify(execFile);
const PACKAGE_DIR = path.dirname(fileURLToPath(import.meta.url));
const BIN_DIR = path.resolve(PACKAGE_DIR, '../node_modules/.bin');
const DRIZZLE_KIT_BIN = path.join(
  BIN_DIR,
  process.platform === 'win32' ? 'drizzle-kit.cmd' : 'drizzle-kit',
);

function disposableUrl(): string {
  const base = new URL(ADMIN_URL);
  base.pathname = `/${DISPOSABLE_DB}`;
  return base.toString();
}

const ORIGINAL_DATABASE_URL = process.env.DATABASE_URL;

async function recreateGlobalDb(url: string): Promise<void> {
  process.env.DATABASE_URL = url;
  const globals = globalThis as {
    __reeltorDb__?: unknown;
    __reeltorPgClient__?: { end?: (opts?: { timeout?: number }) => Promise<void> };
  };
  await globals.__reeltorPgClient__?.end?.({ timeout: 5 }).catch(() => {});
  globals.__reeltorDb__ = undefined;
  globals.__reeltorPgClient__ = undefined;
  // client.ts binds once at import; force a fresh postgres handle onto the
  // existing drizzle export so changeMemberRole uses the disposable DB.
  const { db } = await import('./client');
  const client = postgres(url, { max: 10 });
  globals.__reeltorPgClient__ = client;
  const fresh = drizzle(client, { schema });
  Object.assign(db, fresh);
  globals.__reeltorDb__ = db;
}

let admin: ReturnType<typeof postgres>;
let localSql: ReturnType<typeof postgres>;
let localDb: ReturnType<typeof drizzle<typeof schema>>;

async function seedUser(emailPrefix = 'role01'): Promise<string> {
  const [u] = await localDb
    .insert(schema.users)
    .values({
      email: `${emailPrefix}-${randomUUID()}@test.local`,
    })
    .returning({ id: schema.users.id });
  if (!u) throw new Error('seed user failed');
  return u.id;
}

async function seedTeam(): Promise<{
  ownerId: string;
  agentId: string;
  orgId: string;
}> {
  const ownerId = await seedUser('owner');
  const agentId = await seedUser('agent');
  const [org] = await localDb
    .insert(schema.organizations)
    .values({
      name: 'Role01 Team',
      slug: `role01-${randomUUID().slice(0, 8)}`,
      ownerUserId: ownerId,
    })
    .returning({ id: schema.organizations.id });
  if (!org) throw new Error('seed org failed');
  await localDb.insert(schema.orgMembers).values([
    {
      orgId: org.id,
      userId: ownerId,
      role: 'manager',
      status: 'active',
    },
    {
      orgId: org.id,
      userId: agentId,
      role: 'agent',
      status: 'active',
    },
  ]);
  await localDb
    .update(schema.users)
    .set({ activeOrgId: org.id })
    .where(eq(schema.users.id, agentId));
  return { ownerId, agentId, orgId: org.id };
}

async function seedListing(input: {
  userId: string;
  orgId: string | null;
  status?: 'draft' | 'active' | 'pending' | 'held' | 'sold' | 'rented';
}): Promise<string> {
  const [row] = await localDb
    .insert(schema.listings)
    .values({
      userId: input.userId,
      orgId: input.orgId,
      slug: `l-${randomUUID().slice(0, 10)}`,
      addressFull: '1 Role01 St',
      status: input.status ?? 'active',
    })
    .returning({ id: schema.listings.id });
  if (!row) throw new Error('seed listing failed');
  return row.id;
}

beforeAll(async () => {
  admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  await admin.unsafe(
    `DROP DATABASE IF EXISTS ${DISPOSABLE_DB} WITH (FORCE)`,
  );
  await admin.unsafe(`CREATE DATABASE ${DISPOSABLE_DB} OWNER reeltor`);

  const url = disposableUrl();
  await execFileP(DRIZZLE_KIT_BIN, ['push', '--force'], {
    cwd: path.resolve(PACKAGE_DIR, '..'),
    env: { ...process.env, DATABASE_URL: url },
  });
  localSql = postgres(url, { max: 10, onnotice: () => {} });
  localDb = drizzle(localSql, { schema });
  await recreateGlobalDb(url);
}, 60_000);

afterAll(async () => {
  await localSql?.end({ timeout: 5 }).catch(() => {});
  const globals = globalThis as {
    __reeltorDb__?: unknown;
    __reeltorPgClient__?: { end?: (opts?: { timeout?: number }) => Promise<void> };
  };
  await globals.__reeltorPgClient__?.end?.({ timeout: 5 }).catch(() => {});
  globals.__reeltorDb__ = undefined;
  globals.__reeltorPgClient__ = undefined;
  // Restore the shared test DB handle for any subsequent package suites.
  if (ORIGINAL_DATABASE_URL) {
    await recreateGlobalDb(ORIGINAL_DATABASE_URL).catch(() => {});
  }
  await admin
    ?.unsafe(`DROP DATABASE IF EXISTS ${DISPOSABLE_DB} WITH (FORCE)`)
    .catch(() => {});
  await admin?.end({ timeout: 5 }).catch(() => {});
}, 60_000);

beforeEach(async () => {
  // Disposable DB is exclusive to this file; truncate the workspace tables we
  // touch so cases stay independent without wiping the whole catalog.
  await localSql`
    TRUNCATE
      marketing_generation_locks,
      listing_imports,
      videos,
      listings,
      org_members,
      organizations,
      users
    CASCADE
  `;
});

describe('Agent→Viewer active spend-producing Team work (ROLE-01)', () => {
  it('rejects demotion when the agent owns an active Team listing', async () => {
    const { ownerId, agentId, orgId } = await seedTeam();
    await seedListing({ userId: agentId, orgId, status: 'active' });

    await expect(
      changeMemberRole({ orgId, userId: agentId, role: 'viewer', actorUserId: ownerId }),
    ).rejects.toMatchObject({
      name: 'OrgError',
      code: 'active_team_work',
    });

    const [member] = await localDb
      .select({ role: schema.orgMembers.role })
      .from(schema.orgMembers)
      .where(
        and(
          eq(schema.orgMembers.orgId, orgId),
          eq(schema.orgMembers.userId, agentId),
        ),
      );
    expect(member?.role).toBe('agent');
  });

  it('allows demotion after the Team listing is reassigned', async () => {
    const { ownerId, agentId, orgId } = await seedTeam();
    const listingId = await seedListing({
      userId: agentId,
      orgId,
      status: 'active',
    });

    await expect(
      changeMemberRole({ orgId, userId: agentId, role: 'viewer', actorUserId: ownerId }),
    ).rejects.toBeInstanceOf(OrgError);

    await reassignListing({ orgId, listingId, toUserId: ownerId });
    await expect(
      changeMemberRole({ orgId, userId: agentId, role: 'viewer', actorUserId: ownerId }),
    ).resolves.toBeUndefined();

    const [member] = await localDb
      .select({ role: schema.orgMembers.role })
      .from(schema.orgMembers)
      .where(
        and(
          eq(schema.orgMembers.orgId, orgId),
          eq(schema.orgMembers.userId, agentId),
        ),
      );
    expect(member?.role).toBe('viewer');
  });

  it('allows demotion after the Team listing is deactivated (sold)', async () => {
    const { ownerId, agentId, orgId } = await seedTeam();
    const listingId = await seedListing({
      userId: agentId,
      orgId,
      status: 'active',
    });
    await localDb
      .update(schema.listings)
      .set({ status: 'sold' })
      .where(eq(schema.listings.id, listingId));

    await expect(
      changeMemberRole({ orgId, userId: agentId, role: 'viewer', actorUserId: ownerId }),
    ).resolves.toBeUndefined();
  });

  it('ignores Personal listings and other-org Team work', async () => {
    const { ownerId, agentId, orgId } = await seedTeam();
    // Personal work (org_id NULL) must never block Team demotion.
    await seedListing({ userId: agentId, orgId: null, status: 'active' });

    // Another org's agent can own active spend-producing work; it must not
    // influence demotion inside this org (org_id predicate).
    const other = await seedTeam();
    await seedListing({
      userId: other.agentId,
      orgId: other.orgId,
      status: 'active',
    });

    await localDb.transaction(async (tx) => {
      expect(
        await hasActiveSpendProducingTeamWork(tx, orgId, agentId),
      ).toBe(false);
      expect(
        await hasActiveSpendProducingTeamWork(tx, orgId, other.agentId),
      ).toBe(false);
      expect(
        await hasActiveSpendProducingTeamWork(tx, other.orgId, other.agentId),
      ).toBe(true);
    });

    await expect(
      changeMemberRole({ orgId, userId: agentId, role: 'viewer', actorUserId: ownerId }),
    ).resolves.toBeUndefined();
  });


  it('blocks on pending Team listing_imports and marketing generation locks', async () => {
    const { ownerId, agentId, orgId } = await seedTeam();
    await localDb.insert(schema.listingImports).values({
      userId: agentId,
      orgId,
      sourceUrl: 'https://example.com/listing/1',
      status: 'pending',
    });
    await expect(
      changeMemberRole({ orgId, userId: agentId, role: 'viewer', actorUserId: ownerId }),
    ).rejects.toMatchObject({ code: 'active_team_work' });

    await localDb
      .update(schema.listingImports)
      .set({ status: 'failed' })
      .where(
        and(
          eq(schema.listingImports.userId, agentId),
          eq(schema.listingImports.orgId, orgId),
        ),
      );
    // Raw insert avoids schema-drift columns (workspace_lease_*) that may be
    // absent on the reeltor_test template while still covering the lock table.
    await localSql`
      INSERT INTO marketing_generation_locks (user_id, org_id, request_id)
      VALUES (${agentId}::uuid, ${orgId}::uuid, ${`req-${randomUUID()}`})
    `;
    await expect(
      changeMemberRole({ orgId, userId: agentId, role: 'viewer', actorUserId: ownerId }),
    ).rejects.toMatchObject({ code: 'active_team_work' });
  });

  it('hasActiveSpendProducingTeamWork is false for empty / out-of-scope rows', async () => {
    const { ownerId, agentId, orgId } = await seedTeam();
    await localDb.transaction(async (tx) => {
      expect(await hasActiveSpendProducingTeamWork(tx, orgId, agentId)).toBe(
        false,
      );
    });
    await seedListing({ userId: agentId, orgId: null, status: 'active' });
    await localDb.transaction(async (tx) => {
      expect(await hasActiveSpendProducingTeamWork(tx, orgId, agentId)).toBe(
        false,
      );
    });
  });

  it('serializes demotion behind the workspace-transition lock (no TOCTOU grant)', async () => {
    const { ownerId, agentId, orgId } = await seedTeam();
    const listingId = await seedListing({
      userId: agentId,
      orgId,
      status: 'active',
    });

    // Session A holds the member's workspace-transition lock (same lock
    // changeMemberRole takes) while Session B attempts demotion — B must wait,
    // then still observe the active listing and reject.
    const holder = postgres(disposableUrl(), { max: 1, onnotice: () => {} });
    const holderDb = drizzle(holder, { schema });
    let releaseHolder!: () => void;
    const holderReleased = new Promise<void>((resolve) => {
      releaseHolder = resolve;
    });
    let holderPid!: number;
    let holderAcquired!: () => void;
    const holderReady = new Promise<void>((resolve) => {
      holderAcquired = resolve;
    });

    const holderTxn = holderDb.transaction(async (tx) => {
      const [session] = await tx.execute<{ pid: number }>(
        sql`SELECT pg_backend_pid() AS pid`,
      );
      if (!session) throw new Error('failed to identify holder session');
      holderPid = session.pid;
      await lockWorkspaceTransition(tx, agentId);
      holderAcquired();
      await holderReleased;
    });
    await holderReady;

    let demoteSettled = false;
    const demotePromise = changeMemberRole({
      orgId,
      userId: agentId,
      role: 'viewer',
      actorUserId: ownerId,
    }).then(
      (value) => {
        demoteSettled = true;
        return value;
      },
      (error: unknown) => {
        demoteSettled = true;
        throw error;
      },
    );

    // Prove B remains pending while A owns the transition lock (pg contention).
    const blockDeadline = Date.now() + 5_000;
    let blocked = false;
    while (Date.now() < blockDeadline) {
      const rows = await localDb.execute<{ pid: number }>(sql`
        SELECT pid FROM pg_stat_activity
        WHERE ${holderPid} = ANY (pg_blocking_pids(pid))
      `);
      if (rows.length > 0) {
        blocked = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(blocked).toBe(true);
    expect(demoteSettled).toBe(false);

    releaseHolder();
    await holderTxn;
    await holder.end({ timeout: 5 });

    // After release: demotion proceeds, still sees active listing, rejects.
    await expect(demotePromise).rejects.toMatchObject({
      code: 'active_team_work',
    });
    expect(demoteSettled).toBe(true);

    // Control: after reassignment under the same lock family, demotion works.
    await reassignListing({ orgId, listingId, toUserId: ownerId });
    await expect(
      changeMemberRole({ orgId, userId: agentId, role: 'viewer', actorUserId: ownerId }),
    ).resolves.toBeUndefined();
  });

  it('does not block non-Agent→Viewer role changes even with active Team work', async () => {
    const { ownerId, agentId, orgId } = await seedTeam();
    await seedListing({ userId: agentId, orgId, status: 'active' });

    // Agent→Manager is allowed with active work (not the demotion path).
    await expect(
      changeMemberRole({ orgId, userId: agentId, role: 'manager', actorUserId: ownerId }),
    ).resolves.toBeUndefined();

    // Manager→Agent still allowed.
    await expect(
      changeMemberRole({ orgId, userId: agentId, role: 'agent', actorUserId: ownerId }),
    ).resolves.toBeUndefined();
  });
});

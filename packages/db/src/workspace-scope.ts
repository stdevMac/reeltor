import { AsyncLocalStorage } from 'node:async_hooks';
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { db } from './client';
import { orgMembers, users, type OrgRole } from './schema';

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type WorkspaceScopeExecutor = typeof db | Transaction;

/**
 * Serialize changes to the workspace that owns a user's paid-credit scope.
 *
 * This lock is deliberately independent of Personal/Team scope: callers take
 * it before resolving that scope, then take the resolved (scope, kind) lock.
 * Team creation takes the same lock before any user/member/ledger row lock, so
 * a credit write can never resolve Personal on one side of the transition and
 * commit after the owner's balance has moved to Team.
 *
 * Global money-path order:
 *   workspace transition -> resolved scope/kind -> database rows
 */
export async function lockWorkspaceTransition(
  executor: Transaction,
  userId: string,
): Promise<void> {
  await executor.execute(
    sql`SELECT pg_advisory_xact_lock(72101, hashtext(${userId}))`,
  );
}

export type WorkspaceScope =
  | { kind: 'personal'; userId: string }
  | {
      kind: 'organization';
      orgId: string;
      actorUserId: string;
      role: OrgRole;
    };

export type WorkspaceScopeUnavailableReason =
  | 'membership-missing'
  | 'membership-inactive';

/** A Team was explicitly selected, but it cannot be used by this actor. */
export class WorkspaceScopeUnavailableError extends Error {
  readonly code = 'WORKSPACE_SCOPE_UNAVAILABLE' as const;

  constructor(
    readonly actorUserId: string,
    readonly requestedOrgId: string,
    readonly reason: WorkspaceScopeUnavailableReason,
  ) {
    super(`selected Team workspace is unavailable: ${reason}`);
    this.name = 'WorkspaceScopeUnavailableError';
  }
}

/**
 * A Team-wide uniqueness key exists, but the winning row is assigned to a
 * different human actor. Team uniqueness prevents duplicates; it never grants
 * mutation authority over the other assignee's row.
 */
export class AssignedRecordCollisionError extends Error {
  readonly code = 'ASSIGNED_RECORD_COLLISION' as const;

  constructor(
    readonly recordType: 'conversation' | 'lead',
    readonly identityKey: string,
  ) {
    super(`${recordType} identity is assigned to another Team member`);
    this.name = 'AssignedRecordCollisionError';
  }
}

export interface ScopedTable {
  userId: AnyPgColumn;
  orgId: AnyPgColumn;
}

type WorkspaceScopeMemoStore = {
  byUser: Map<string, WorkspaceScope>;
};

const workspaceScopeMemo = new AsyncLocalStorage<WorkspaceScopeMemoStore>();

/**
 * Per-turn memo for `resolveWorkspaceScope` on the default `db` executor.
 * Nested calls reuse the same map. Transactional lookups never read or write
 * this store — they must see the executor's snapshot.
 */
export function runWithWorkspaceScopeMemo<T>(fn: () => T): T {
  if (workspaceScopeMemo.getStore()) return fn();
  return workspaceScopeMemo.run({ byUser: new Map() }, fn);
}

/** Test helper: seed the current ALS map without a database round-trip. */
export function seedWorkspaceScopeMemo(
  userId: string,
  scope: WorkspaceScope,
): void {
  const store = workspaceScopeMemo.getStore();
  if (!store) {
    throw new Error('seedWorkspaceScopeMemo outside runWithWorkspaceScopeMemo');
  }
  store.byUser.set(userId, scope);
}

/** Test helper: read the current ALS map without a database round-trip. */
export function peekWorkspaceScopeMemo(
  userId: string,
): WorkspaceScope | undefined {
  return workspaceScopeMemo.getStore()?.byUser.get(userId);
}

/**
 * Resolve a user's selected workspace. Personal is an explicit selection
 * (`active_org_id IS NULL`), never a fallback for an unavailable Team.
 *
 * Inside `runWithWorkspaceScopeMemo`, default-`db` lookups are reused for the
 * same userId. Passing a transaction executor always hits the database.
 */
export async function resolveWorkspaceScope(
  userId: string,
  executor: WorkspaceScopeExecutor = db,
): Promise<WorkspaceScope> {
  if (executor === db) {
    const hit = workspaceScopeMemo.getStore()?.byUser.get(userId);
    if (hit) return hit;
  }

  const scope = await lookupWorkspaceScope(userId, executor);

  if (executor === db) {
    workspaceScopeMemo.getStore()?.byUser.set(userId, scope);
  }
  return scope;
}

async function lookupWorkspaceScope(
  userId: string,
  executor: WorkspaceScopeExecutor,
): Promise<WorkspaceScope> {
  const [row] = await executor
    .select({
      activeOrgId: users.activeOrgId,
      memberOrgId: orgMembers.orgId,
      role: orgMembers.role,
      memberStatus: orgMembers.status,
    })
    .from(users)
    .leftJoin(
      orgMembers,
      and(
        eq(orgMembers.userId, users.id),
        eq(orgMembers.orgId, users.activeOrgId),
      ),
    )
    .where(eq(users.id, userId))
    .limit(1);

  if (!row) {
    throw new Error(`workspace actor not found: ${userId}`);
  }
  if (row.activeOrgId === null) {
    return { kind: 'personal', userId };
  }
  if (
    row.memberOrgId !== row.activeOrgId ||
    !row.role ||
    row.memberStatus !== 'active'
  ) {
    throw new WorkspaceScopeUnavailableError(
      userId,
      row.activeOrgId,
      row.memberStatus === 'removed'
        ? 'membership-inactive'
        : 'membership-missing',
    );
  }

  return {
    kind: 'organization',
    orgId: row.activeOrgId,
    actorUserId: userId,
    role: row.role,
  };
}

export function workspaceOrgId(scope: WorkspaceScope): string | null {
  return scope.kind === 'organization' ? scope.orgId : null;
}

/** Rows assigned to the current human actor inside the immutable scope. */
export function actorRecordPredicate(
  scope: WorkspaceScope,
  table: ScopedTable,
): SQL {
  return scope.kind === 'personal'
    ? and(eq(table.userId, scope.userId), isNull(table.orgId))!
    : and(eq(table.userId, scope.actorUserId), eq(table.orgId, scope.orgId))!;
}

/**
 * Aggregate Team reads span the organization for managers/viewers. Agents
 * remain limited to their own assigned records. Personal always stays actor-
 * scoped and explicitly excludes Team rows.
 */
export function aggregateRecordPredicate(
  scope: WorkspaceScope,
  table: ScopedTable,
): SQL {
  if (scope.kind === 'personal') {
    return actorRecordPredicate(scope, table);
  }
  return scope.role === 'agent'
    ? actorRecordPredicate(scope, table)
    : eq(table.orgId, scope.orgId);
}

import { and, eq, gte, isNull, sql, type SQL } from 'drizzle-orm';
import { db } from './client';
import { listingImports } from './schema';
import {
  workspaceOrgId,
  type WorkspaceScope,
  type WorkspaceScopeExecutor,
} from './workspace-scope';

/** Start of the current rolling 1-month import window. */
export function cycleStartFrom(
  periodEnd: Date | null,
  interval: string,
  now: Date = new Date(),
): Date {
  const base = periodEnd ?? now;
  const d = new Date(base);
  if (interval === 'year') d.setUTCFullYear(d.getUTCFullYear() - 1);
  else d.setUTCMonth(d.getUTCMonth() - 1);
  return d;
}

export interface ImportCapWorkspace {
  actorUserId: string;
  orgId: string | null;
}

export function importCapWorkspaceFromScope(
  scope: WorkspaceScope,
): ImportCapWorkspace {
  return {
    actorUserId:
      scope.kind === 'personal' ? scope.userId : scope.actorUserId,
    orgId: workspaceOrgId(scope),
  };
}

export function workspaceImportPredicate(
  workspace: ImportCapWorkspace,
): SQL {
  return workspace.orgId === null
    ? and(
        eq(listingImports.userId, workspace.actorUserId),
        isNull(listingImports.orgId),
      )!
    : eq(listingImports.orgId, workspace.orgId);
}

export async function resolveImportCycleStart(
  _workspace: ImportCapWorkspace,
  _executor: WorkspaceScopeExecutor = db,
  now: Date = new Date(),
): Promise<Date> {
  return cycleStartFrom(null, 'month', now);
}

export async function countWorkspaceImportsInCycle(
  workspace: ImportCapWorkspace,
  cycleStart: Date,
  executor: WorkspaceScopeExecutor = db,
): Promise<number> {
  const [row] = await executor
    .select({ value: sql<number>`count(*)::int` })
    .from(listingImports)
    .where(
      and(
        workspaceImportPredicate(workspace),
        gte(listingImports.createdAt, cycleStart),
        sql`${listingImports.status} <> 'failed'`,
      ),
    );
  return row?.value ?? 0;
}

export class ImportCapExceededError extends Error {
  readonly code = 'import_limit_exceeded' as const;

  constructor(
    public readonly cap: number,
    public readonly used: number,
  ) {
    super(`import cap reached (${used}/${cap})`);
    this.name = 'ImportCapExceededError';
  }
}

/**
 * Imports the workspace may still create this cycle, or null when uncapped.
 *
 * Holds a workspace lock until commit, so concurrent requests cannot all read
 * the same count. Rows are counted instead of a usage counter because a failed
 * import must give its slot back. Take the actor's users row lock first: every
 * import writer locks in that order.
 */
export async function lockRemainingImports(
  tx: WorkspaceScopeExecutor,
  workspace: ImportCapWorkspace,
  cap: number | null,
  now: Date = new Date(),
): Promise<{ used: number; remaining: number } | null> {
  if (cap === null) return null;
  const key = `import-cap:${workspace.orgId ?? workspace.actorUserId}`;
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`,
  );
  const cycleStart = await resolveImportCycleStart(workspace, tx, now);
  const used = await countWorkspaceImportsInCycle(workspace, cycleStart, tx);
  return { used, remaining: Math.max(0, cap - used) };
}

/** Reserve room for one import in the caller's transaction, or throw. */
export async function assertImportSlot(
  tx: WorkspaceScopeExecutor,
  workspace: ImportCapWorkspace,
  cap: number | null,
  now: Date = new Date(),
): Promise<void> {
  const room = await lockRemainingImports(tx, workspace, cap, now);
  if (room && room.remaining === 0) {
    throw new ImportCapExceededError(cap!, room.used);
  }
}

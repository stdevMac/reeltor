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

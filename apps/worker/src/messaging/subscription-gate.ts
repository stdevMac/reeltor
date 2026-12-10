import { and, eq } from 'drizzle-orm';
import {
  db,
  orgMembers,
  resolveWorkspaceScope,
  users,
  workspaceOrgId,
  type WorkspaceScopeExecutor,
} from '@reeltor/db';

export interface WaServiceScope {
  userId: string;
  orgId: string | null;
}

/**
 * Open-source workspace access check for messaging operations.
 * Personal workspaces are always active when the user row exists; team
 * workspaces require an active non-viewer membership. Zero subscription gates.
 */
export async function resolveWaServiceAccess(
  scope: WaServiceScope,
  executor: WorkspaceScopeExecutor = db,
): Promise<boolean> {
  if (scope.orgId === null) {
    const [row] = await executor
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, scope.userId))
      .limit(1);
    return Boolean(row);
  }

  const [row] = await executor
    .select({ role: orgMembers.role })
    .from(users)
    .innerJoin(
      orgMembers,
      and(
        eq(orgMembers.userId, users.id),
        eq(orgMembers.orgId, scope.orgId),
        eq(orgMembers.status, 'active'),
      ),
    )
    .where(eq(users.id, scope.userId))
    .limit(1);
  return Boolean(row && row.role !== 'viewer');
}

/** Boot/lazy-hydration variant based on the user's selected workspace. */
export async function resolveSelectedWaServiceAccess(
  userId: string,
): Promise<boolean> {
  try {
    const selected = await resolveWorkspaceScope(userId);
    return resolveWaServiceAccess({
      userId,
      orgId: workspaceOrgId(selected),
    });
  } catch {
    return false;
  }
}

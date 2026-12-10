import { and, eq, isNull, or, type SQL } from 'drizzle-orm';
import {
  actorRecordPredicate,
  type ScopedTable,
  type WorkspaceScope,
} from './workspace-scope';

export type VisibilitySetting = 'org' | 'assigned';

/**
 * Pure mode resolution. Defaults preserve today's aggregate behaviour:
 * managers/viewers see the org; agents always see only their own rows.
 * When the owner turns the toggle to 'assigned', managers and viewers are
 * restricted to actor scope as well.
 */
export function visibilityMode(input: {
  role: 'manager' | 'agent' | 'viewer';
  leadVisibility: VisibilitySetting;
}): 'org' | 'actor' {
  if (input.role === 'agent') return 'actor';
  return input.leadVisibility === 'assigned' ? 'actor' : 'org';
}

/**
 * Lead-bank visibility. Personal always uses actor scope. Restricted org
 * mode keeps UNASSIGNED (userId null) rows visible so a buyer cannot vanish
 * from every teammate at once.
 *
 * Does NOT modify aggregateRecordPredicate — money paths stay untouched.
 */
export function leadVisibilityPredicate(
  scope: WorkspaceScope,
  settings: { leadVisibility: VisibilitySetting },
  table: ScopedTable,
): SQL {
  if (scope.kind === 'personal') return actorRecordPredicate(scope, table);
  const mode = visibilityMode({
    role: scope.role,
    leadVisibility: settings.leadVisibility,
  });
  if (mode === 'org') return eq(table.orgId, scope.orgId);
  return and(
    eq(table.orgId, scope.orgId),
    or(eq(table.userId, scope.actorUserId), isNull(table.userId)),
  )!;
}

/** Conversation twin of leadVisibilityPredicate (same semantics). */
export function clientVisibilityPredicate(
  scope: WorkspaceScope,
  settings: { clientVisibility: VisibilitySetting },
  table: ScopedTable,
): SQL {
  if (scope.kind === 'personal') return actorRecordPredicate(scope, table);
  const mode = visibilityMode({
    role: scope.role,
    leadVisibility: settings.clientVisibility,
  });
  if (mode === 'org') return eq(table.orgId, scope.orgId);
  return and(
    eq(table.orgId, scope.orgId),
    or(eq(table.userId, scope.actorUserId), isNull(table.userId)),
  )!;
}

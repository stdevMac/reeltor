import { cache } from 'react';
import {
  getOrgContext,
  resolveWorkspaceScope,
  type OrgContext,
  type User,
  type WorkspaceScope,
} from '@reeltor/db';
import { ensureUser } from './ensure-user';
import {
  authorizeWorkspaceMutation,
  ViewerReadOnlyError,
} from './mutation-authorization';

export { authorizeWorkspaceMutation, ViewerReadOnlyError } from './mutation-authorization';

/**
 * Thrown when an authenticated user lacks the role required for an action
 * (e.g. an agent attempting a manager-only mutation). Mapped to HTTP 403 by
 * `handleApiError` and to a thrown error in server actions the UI maps to copy.
 */
export class ForbiddenError extends Error {
  constructor(message = 'forbidden') {
    super(message);
    this.name = 'ForbiddenError';
  }
}

export interface AppOrgContext {
  user: User;
  /** Null when the user is solo (no active org). */
  org: OrgContext | null;
}

/**
 * The authenticated user plus their active-org context (role, member set). The
 * single seam every team-aware page/route/action uses. Cached per request so
 * repeated calls within a render (guards + page body) hit the DB once.
 */
export async function getAppOrgContext(): Promise<AppOrgContext> {
  const user = await ensureUser();
  const org = await getOrgContext(user.id);
  return { user, org };
}

export const getAppOrgContextCached = cache(getAppOrgContext);

export interface VisibleScope {
  user: User;
  org: OrgContext | null;
  /** Immutable content-authorization identity. Never derive content access
   * from the current membership roster: former/current members may own rows in
   * multiple Personal/Team workspaces at the same time. */
  scope: WorkspaceScope;
  /** True when the actor can see beyond their own work. */
  canSeeAll: boolean;
}

export async function getVisibleScope(): Promise<VisibleScope> {
  const { user, org } = await getAppOrgContextCached();
  const scope = await resolveWorkspaceScope(user.id);
  const canSeeAll = !!org && (org.role === 'manager' || org.role === 'viewer');
  return {
    user,
    org,
    scope,
    canSeeAll,
  };
}

/** Require the actor to be a manager of an active org. Throws ForbiddenError. */
export async function requireManager(): Promise<{
  user: User;
  org: OrgContext;
}> {
  const { user, org } = await getAppOrgContextCached();
  if (!org || org.role !== 'manager') {
    throw new ForbiddenError('manager role required');
  }
  return { user, org };
}

/**
 * Require the actor to be able to act (manager or agent) in an active org, i.e.
 * NOT a read-only viewer and NOT solo. Throws ForbiddenError.
 */
export async function requireActiveMember(): Promise<{
  user: User;
  org: OrgContext;
}> {
  const { user, org } = await getAppOrgContextCached();
  if (!org) throw new ForbiddenError('not in an organization');
  if (org.role === 'viewer') throw new ForbiddenError('viewers are read-only');
  return { user, org };
}

/**
 * Thrown by assertNotViewer when the actor's ACTIVE org membership is a
 * read-only viewer. Distinct from ForbiddenError so callers can map it to the
 * dedicated `viewer_read_only` code (403) without conflating it with the
 * generic manager-only forbidden path. handleApiError maps it to 403.
 */
/**
 * Reject ONLY when the actor's active org membership has role 'viewer'. A strict
 * NO-OP for:
 *   - solo users (no active org — `org` is null),
 *   - owner (manager) and agent members.
 * This is the read-only enforcement seam every credit-spending / content-creating
 * server entry point calls. Unlike requireActiveMember it does not throw for solo
 * users, so it can be dropped into paths that must keep working for solo agents.
 */
export async function assertNotViewer(): Promise<{
  user: User;
  scope: WorkspaceScope;
}> {
  const user = await ensureUser();
  const scope = await authorizeWorkspaceMutation(user.id);
  return { user, scope };
}

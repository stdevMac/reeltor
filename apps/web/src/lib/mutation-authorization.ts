import {
  db,
  resolveWorkspaceScope,
  WorkspaceMutationViewerError,
  type WorkspaceScope,
} from '@reeltor/db';

/** Stable web-layer name for the DB authority failure. */
export { WorkspaceMutationViewerError as ViewerReadOnlyError } from '@reeltor/db';

/**
 * Resolve the actor's selected workspace and authorize a command against it.
 *
 * This is intentionally independent from React request caches: route handlers,
 * server actions and callbacks all receive the same authoritative DB-backed
 * role decision. Call immediately after authentication and before rate limits,
 * storage, queues, providers or writes.
 */
export async function authorizeWorkspaceMutation(
  userId: string,
): Promise<WorkspaceScope> {
  const scope = await resolveWorkspaceScope(userId, db);
  if (scope.kind === 'organization' && scope.role === 'viewer') {
    throw new WorkspaceMutationViewerError();
  }
  return scope;
}

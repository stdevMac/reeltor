import type { OrgRole } from '@reeltor/db';

/**
 * Roles a manager may assign when inviting or editing members.
 * Server policy: only the organization owner may invite or promote Managers
 * (see inviteMemberAction / changeRoleAction owner_only gate).
 */
export type AssignableRole = 'manager' | 'agent' | 'viewer';

/** Capability derived from authoritative ownership — not from the manager role. */
export function canManageManagersFromActor(isOwner: boolean): boolean {
  return isOwner;
}

/**
 * Roles offered on the invite form. Non-owners never see Manager: the server
 * would reject it with owner_only, so the option must not be present.
 */
export function inviteRoleOptions(canManageManagers: boolean): AssignableRole[] {
  if (canManageManagers) return ['agent', 'viewer', 'manager'];
  return ['agent', 'viewer'];
}

/**
 * Roles offered on the roster role select.
 * - Non-owners cannot promote to Manager.
 * - If the member is already a Manager, keep Manager in the list so the current
 *   value remains displayable, but still hide it as a promotion target for peers
 *   who are not Managers when canManageManagers is false.
 */
export function changeRoleOptions(
  canManageManagers: boolean,
  currentRole: OrgRole,
): AssignableRole[] {
  if (canManageManagers) return ['manager', 'agent', 'viewer'];
  if (currentRole === 'manager') return ['manager', 'agent', 'viewer'];
  return ['agent', 'viewer'];
}

/** Whether the UI should surface Agent→Viewer impact guidance. */
export function showAgentToViewerImpact(
  currentRole: OrgRole,
  selectedRole: AssignableRole | OrgRole,
): boolean {
  return currentRole === 'agent' && selectedRole === 'viewer';
}

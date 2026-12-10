import { describe, expect, it } from 'vitest';
import {
  canManageManagersFromActor,
  changeRoleOptions,
  inviteRoleOptions,
  showAgentToViewerImpact,
} from './role-eligibility';

describe('role eligibility (ROLE-01 / ROLE-02 policy matrix)', () => {
  it('derives canManageManagers only from ownership', () => {
    expect(canManageManagersFromActor(true)).toBe(true);
    expect(canManageManagersFromActor(false)).toBe(false);
  });

  it('invite: owner may offer Manager; non-owner Manager may not', () => {
    expect(inviteRoleOptions(true)).toEqual(['agent', 'viewer', 'manager']);
    expect(inviteRoleOptions(false)).toEqual(['agent', 'viewer']);
    expect(inviteRoleOptions(false)).not.toContain('manager');
  });

  it('change-role: non-owner cannot promote, but preserves an existing Manager value', () => {
    expect(changeRoleOptions(false, 'agent')).toEqual(['agent', 'viewer']);
    expect(changeRoleOptions(false, 'viewer')).toEqual(['agent', 'viewer']);
    // Existing Manager stays selectable for display; demotion to agent/viewer remains allowed.
    expect(changeRoleOptions(false, 'manager')).toEqual([
      'manager',
      'agent',
      'viewer',
    ]);
    expect(changeRoleOptions(true, 'agent')).toEqual([
      'manager',
      'agent',
      'viewer',
    ]);
  });

  it('surfaces Agent→Viewer impact only when demoting an Agent to Viewer', () => {
    expect(showAgentToViewerImpact('agent', 'viewer')).toBe(true);
    expect(showAgentToViewerImpact('agent', 'agent')).toBe(false);
    expect(showAgentToViewerImpact('viewer', 'viewer')).toBe(false);
    expect(showAgentToViewerImpact('manager', 'viewer')).toBe(false);
  });
});

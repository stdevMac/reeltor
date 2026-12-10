// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  changeRoleAction,
  setCapsAction,
  removeMemberAction,
  setAvailabilityAction,
  refresh,
  toastError,
} = vi.hoisted(() => ({
  changeRoleAction: vi.fn(),
  setCapsAction: vi.fn(),
  removeMemberAction: vi.fn(),
  setAvailabilityAction: vi.fn(),
  refresh: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../_actions', () => ({
  changeRoleAction,
  setCapsAction,
  removeMemberAction,
  setAvailabilityAction,
}));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn() }),
}));
vi.mock('@/components/toast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn() }),
}));
// NOTE: mocking next-intl means these tests can NEVER catch a namespace
// missing from the client bundle (ROUTE_CLIENT_NAMESPACES.app): the real app
// would render raw keys while this suite stays green. That gap is covered by
// the static sweep in src/lib/client-messages.test.ts.
const ROLE_COPY: Record<string, string> = {
  'members.roleManager': 'Manager',
  'members.roleAgent': 'Agent',
  'members.roleViewer': 'Viewer',
  'roles.helpViewer':
    'Can read all team work across the organization, but cannot make changes.',
  'roles.helpAgent':
    'Can create and edit their own Team work. Cannot see other agents’ records or manage members.',
  'roles.helpManager':
    'Can invite Agents and Viewers, set caps, and reassign team work. Cannot invite or promote other Managers.',
  'roles.ownerOnlyManagers':
    'Only the team owner can invite or promote Managers.',
  'roles.agentToViewerImpact':
    'Changing an Agent to Viewer is only possible after their active Team work is reassigned or deactivated. Viewers cannot spend credits or mutate records.',
  'roles.roleChanged': 'Role updated.',
  'errors.active_team_work':
    'Reassign or deactivate this member’s active Team work before changing them from Agent to Viewer.',
  'errors.workspace_mutation_in_progress':
    'This member has Team work in progress. Reassign or deactivate their work, or wait for the current operation to finish, then try changing their role again.',
};
vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, vars?: Record<string, unknown>) => {
    if (ROLE_COPY[key]) return ROLE_COPY[key];
    return vars ? `${key}:${JSON.stringify(vars)}` : key;
  },
}));

import { MemberRow, toCap, type MemberRowData } from './member-row';

function member(overrides: Partial<MemberRowData> = {}): MemberRowData {
  return {
    userId: 'm1',
    name: 'Bob Agent',
    email: 'bob@br.com',
    role: 'agent',
    isOwner: false,
    acceptingLeads: true,
    caps: { video: null, message: null, touchup: null },
    usage: { video: 0, message: 0, touchup: 0 },
    ...overrides,
  };
}

function renderRow(
  props: Partial<{
    member: MemberRowData;
    isSelf: boolean;
    reassignTargets: [];
    canManageManagers: boolean;
  }> = {},
) {
  return render(
    <MemberRow
      member={props.member ?? member()}
      isSelf={props.isSelf ?? false}
      reassignTargets={props.reassignTargets ?? []}
      canManageManagers={props.canManageManagers ?? true}
    />,
  );
}

afterEach(cleanup);
beforeEach(() => vi.clearAllMocks());

describe('MemberRow', () => {
  it('changes role via changeRoleAction', async () => {
    changeRoleAction.mockResolvedValue({ ok: true });
    renderRow();
    fireEvent.change(screen.getByLabelText('members.roleLabel'), {
      target: { value: 'viewer' },
    });
    await waitFor(() =>
      expect(changeRoleAction).toHaveBeenCalledWith({ userId: 'm1', role: 'viewer' }),
    );
  });

  it('saves caps: empty input maps to null, numbers parse', async () => {
    setCapsAction.mockResolvedValue({ ok: true });
    renderRow({
      member: member({ caps: { video: 10, message: null, touchup: null } }),
    });
    fireEvent.change(screen.getByLabelText('caps.message'), {
      target: { value: '50' },
    });
    fireEvent.click(screen.getByText('members.save'));
    await waitFor(() =>
      expect(setCapsAction).toHaveBeenCalledWith({
        userId: 'm1',
        video: 10,
        message: 50,
        touchup: null,
      }),
    );
  });

  it('fills the three cap inputs when a preset is selected (does not auto-save)', () => {
    renderRow();

    fireEvent.change(screen.getByLabelText('members.presets.label'), {
      target: { value: 'starter' },
    });

    // Starter = Solo allowance: video 2, message 800, touchup 25.
    expect((screen.getByLabelText('caps.video') as HTMLInputElement).value).toBe('2');
    expect((screen.getByLabelText('caps.message') as HTMLInputElement).value).toBe('800');
    expect((screen.getByLabelText('caps.touchup') as HTMLInputElement).value).toBe('25');
    // The select now reflects the matched preset.
    expect(
      (screen.getByLabelText('members.presets.label') as HTMLSelectElement).value,
    ).toBe('starter');
    // Filling a preset must NOT persist on its own.
    expect(setCapsAction).not.toHaveBeenCalled();
  });

  it('does not render the preset select for the owner row', () => {
    renderRow({
      member: member({ isOwner: true, role: 'manager' }),
      isSelf: true,
    });
    expect(screen.queryByLabelText('members.presets.label')).toBeNull();
  });

  it('locks the role select and hides Remove for the owner', () => {
    renderRow({
      member: member({ isOwner: true, role: 'manager' }),
      isSelf: true,
    });
    expect(
      (screen.getByLabelText('members.roleLabel') as HTMLSelectElement).disabled,
    ).toBe(true);
    expect(screen.queryByText('members.remove')).toBeNull();
  });

  it('hides Remove on the manager own row (isSelf) but keeps it for others', () => {
    const { rerender } = render(
      <MemberRow
        member={member()}
        isSelf
        reassignTargets={[]}
        canManageManagers
      />,
    );
    expect(screen.queryByText('members.remove')).toBeNull();

    rerender(
      <MemberRow
        member={member()}
        isSelf={false}
        reassignTargets={[]}
        canManageManagers
      />,
    );
    expect(screen.getByText('members.remove')).toBeTruthy();
  });

  it('toCap: empty = uncapped, valid parses, garbage/negative is rejected (not uncapped)', () => {
    expect(toCap('')).toBeNull();
    expect(toCap('  ')).toBeNull();
    expect(toCap('5')).toBe(5);
    expect(toCap('7.9')).toBe(7);
    // Rejection, NOT null: garbage paste must never silently widen a limit.
    expect(toCap('abc')).toBeUndefined();
    expect(toCap('-2')).toBeUndefined();
  });

  it('blocks the save and shows invalid_input when a cap field is unparseable', async () => {
    renderRow({
      member: member({ caps: { video: 10, message: null, touchup: null } }),
    });
    fireEvent.change(screen.getByLabelText('caps.video'), {
      target: { value: '-5' },
    });
    fireEvent.click(screen.getByText('members.save'));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith('errors.invalid_input'),
    );
    // The action never fires: submitting would have uncapped the member.
    expect(setCapsAction).not.toHaveBeenCalled();
  });

  // ROLE-02: non-owner Manager must not see a promotion path the server rejects.
  it('does not offer Manager promotion to a non-owner Manager', () => {
    renderRow({ canManageManagers: false });
    expect(screen.queryByRole('option', { name: /^manager$/i })).toBeNull();
    expect(screen.getByRole('option', { name: /^agent$/i })).toBeTruthy();
    expect(screen.getByRole('option', { name: /^viewer$/i })).toBeTruthy();
  });

  it('preserves an existing Manager value for display when actor cannot promote', () => {
    renderRow({
      member: member({ role: 'manager', name: 'Peer Manager' }),
      canManageManagers: false,
    });
    const select = screen.getByLabelText('members.roleLabel') as HTMLSelectElement;
    expect(select.value).toBe('manager');
    expect(screen.getByRole('option', { name: /^manager$/i })).toBeTruthy();
    // Demotion paths remain available.
    expect(screen.getByRole('option', { name: /^agent$/i })).toBeTruthy();
    expect(screen.getByRole('option', { name: /^viewer$/i })).toBeTruthy();
  });

  it('offers Manager when the actor can manage managers', () => {
    renderRow({ canManageManagers: true });
    expect(screen.getByRole('option', { name: /^manager$/i })).toBeTruthy();
  });

  // ROLE-01: capability disclosure + Agent→Viewer impact.
  it('describes Viewer as team-wide read-only access', () => {
    renderRow({ canManageManagers: true });
    fireEvent.change(screen.getByLabelText('members.roleLabel'), {
      target: { value: 'viewer' },
    });
    expect(
      screen.getByText(/read all team work.*cannot make changes/i),
    ).toBeTruthy();
  });

  it('explains Agent→Viewer impact when demoting an Agent', () => {
    renderRow({ member: member({ role: 'agent' }), canManageManagers: true });
    fireEvent.change(screen.getByLabelText('members.roleLabel'), {
      target: { value: 'viewer' },
    });
    expect(
      screen.getByText(/reassigned or deactivated.*cannot spend credits/i),
    ).toBeTruthy();
  });

  it('connects role help to the select via aria-describedby', () => {
    renderRow({ canManageManagers: true });
    const select = screen.getByLabelText('members.roleLabel');
    const describedBy = select.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    // May list multiple ids (help + impact); every listed id must resolve.
    for (const id of describedBy!.split(/\s+/).filter(Boolean)) {
      expect(document.getElementById(id)).toBeTruthy();
    }
  });

  // design §9: completed role changes are announced via polite status.
  it('announces a successful role change via aria-live status', async () => {
    changeRoleAction.mockResolvedValue({ ok: true });
    renderRow();
    fireEvent.change(screen.getByLabelText('members.roleLabel'), {
      target: { value: 'viewer' },
    });
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toMatch(/role updated/i),
    );
    expect(screen.getByRole('status').getAttribute('aria-live')).toBe('polite');
  });

  it('surfaces active_team_work guidance when Agent→Viewer is blocked', async () => {
    changeRoleAction.mockResolvedValue({ ok: false, error: 'active_team_work' });
    renderRow({ member: member({ role: 'agent' }) });
    fireEvent.change(screen.getByLabelText('members.roleLabel'), {
      target: { value: 'viewer' },
    });
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        expect.stringMatching(/reassign or deactivate.*active team work/i),
      ),
    );
    // Preview reverts to the still-persisted Agent role.
    expect(
      (screen.getByLabelText('members.roleLabel') as HTMLSelectElement).value,
    ).toBe('agent');
  });

  it('reverts preview and toasts when workspace mutation fence blocks demotion', async () => {
    changeRoleAction.mockResolvedValue({
      ok: false,
      error: 'workspace_mutation_in_progress',
    });
    renderRow({ member: member({ role: 'agent' }) });
    fireEvent.change(screen.getByLabelText('members.roleLabel'), {
      target: { value: 'viewer' },
    });
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        expect.stringMatching(
          /reassign or deactivate.*or wait|work in progress/i,
        ),
      ),
    );
    expect(
      (screen.getByLabelText('members.roleLabel') as HTMLSelectElement).value,
    ).toBe('agent');
  });

  it('rolls back and emits exactly one generic toast when the role action rejects', async () => {
    changeRoleAction.mockRejectedValue(new Error('server action transport failed'));
    renderRow({ member: member({ role: 'agent' }) });

    fireEvent.change(screen.getByLabelText('members.roleLabel'), {
      target: { value: 'viewer' },
    });

    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(toastError).toHaveBeenCalledWith('errors.generic');
    expect(
      (screen.getByLabelText('members.roleLabel') as HTMLSelectElement).value,
    ).toBe('agent');
    expect(refresh).not.toHaveBeenCalled();
  });
});

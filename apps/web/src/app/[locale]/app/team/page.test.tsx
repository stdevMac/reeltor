import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi, beforeEach } from 'vitest';

const {
  getAppOrgContext,
  getTeamOverview,
  listTeammates,
  maxTeamMembers,
  getUsageCount,
  listMembershipsForUser,
} = vi.hoisted(() => ({
  getAppOrgContext: vi.fn(),
  getTeamOverview: vi.fn(),
  listTeammates: vi.fn(async () => [] as unknown[]),
  maxTeamMembers: vi.fn(() => 25),
  getUsageCount: vi.fn(async () => 2),
  listMembershipsForUser: vi.fn(async () => [] as Array<{ org: { name: string }; role: string }>),
}));

vi.mock('@/lib/org-context', () => ({ getAppOrgContext }));
vi.mock('@/lib/team', () => ({ getTeamOverview, listTeammates }));
vi.mock('@/lib/team-policy', () => ({ maxTeamMembers }));
vi.mock('./_actions', () => ({
  setVisibilityAction: vi.fn(async () => ({ ok: true })),
  setAvailabilityAction: vi.fn(async () => ({ ok: true })),
  changeRoleAction: vi.fn(async () => ({ ok: true })),
  setCapsAction: vi.fn(async () => ({ ok: true })),
  removeMemberAction: vi.fn(async () => ({ ok: true })),
  inviteMemberAction: vi.fn(async () => ({ ok: true })),
  revokeInviteAction: vi.fn(async () => ({ ok: true })),
  leaveTeamAction: vi.fn(async () => ({ ok: true })),
  createTeamAction: vi.fn(async () => ({ ok: true })),
  updateOrgProfileAction: vi.fn(async () => ({ ok: true })),
  switchActiveOrgAction: vi.fn(async () => ({ ok: true })),
  acceptInviteAction: vi.fn(async () => ({ ok: true })),
}));

vi.mock('next-intl/server', () => ({
  getTranslations: vi.fn(
    async () =>
      (key: string, vars?: Record<string, unknown>) =>
        vars ? `${key}:${JSON.stringify(vars)}` : key,
  ),
}));

vi.mock('@reeltor/db', () => ({
  getUsageCount,
  utcMonthPeriodKey: () => '2026-11',
  listMembershipsForUser: (...a: unknown[]) => listMembershipsForUser(...(a as [])),
}));

vi.mock('./_components/create-team-form', () => ({
  CreateTeamForm: () => <div data-testid="create-team-form" />,
}));
const inviteFormProps = vi.hoisted(() => ({
  last: null as null | {
    locale?: string;
    seatBillingOn?: boolean;
    seatPriceUsd?: number | null;
    interval?: 'month' | 'year' | null;
    canManageManagers?: boolean;
  },
}));
vi.mock('./_components/invite-form', () => ({
  InviteForm: (props: {
    locale?: string;
    seatBillingOn?: boolean;
    seatPriceUsd?: number | null;
    interval?: 'month' | 'year' | null;
    canManageManagers?: boolean;
  }) => {
    inviteFormProps.last = props;
    return <div data-testid="invite-form" />;
  },
}));
vi.mock('./_components/company-profile-form', () => ({
  CompanyProfileForm: () => <div data-testid="company-profile-form" />,
}));
vi.mock('./_components/member-row', () => ({
  MemberRow: ({ member }: { member: { name: string } }) => (
    <li data-testid="member-row">{member.name}</li>
  ),
}));
vi.mock('./_components/copy-invite-link', () => ({ CopyInviteLink: () => null }));
vi.mock('./_components/revoke-invite-button', () => ({
  RevokeInviteButton: () => <button data-testid="revoke" />,
}));
vi.mock('./_components/leave-team-button', () => ({
  LeaveTeamButton: () => <button data-testid="leave-team" />,
}));
vi.mock('./_components/availability-toggle', () => ({
  AvailabilityToggle: () => <div data-testid="availability-toggle" />,
}));

import TeamPage from './page';

const OWNER = 'owner_1';

function overview(
  overrides: Partial<{
    members: unknown[];
    pendingInvites: unknown[];
    seats: number;
  }> = {},
) {
  return {
    members: [
      {
        userId: OWNER,
        name: 'Ana Owner',
        email: 'ana@br.com',
        role: 'manager',
        isOwner: true,
        caps: { video: null, message: null, touchup: null },
        usage: { video: 0, message: 0, touchup: 0 },
        activity: { activeListings: 0, leads: 0 },
      },
    ],
    pendingInvites: [],
    seats: 1,
    ...overrides,
  };
}

async function renderPage(searchParams: { created?: string } = {}) {
  const el = await TeamPage({
    params: Promise.resolve({ locale: 'en' }),
    searchParams: Promise.resolve(searchParams),
  });
  return renderToStaticMarkup(el);
}

beforeEach(() => {
  vi.clearAllMocks();
  maxTeamMembers.mockReturnValue(25);
  getUsageCount.mockResolvedValue(2);
  listMembershipsForUser.mockResolvedValue([]);
  listTeammates.mockResolvedValue([]);
  inviteFormProps.last = null;
});

describe('TeamPage (OSS self-hosted)', () => {
  it('shows the create-team form when user has no team (no SaaS paywall)', async () => {
    getAppOrgContext.mockResolvedValue({ user: { id: OWNER }, org: null });

    const html = await renderPage();
    expect(html).toContain('data-testid="create-team-form"');
    expect(html).not.toContain('/en/app/billing');
  });

  it('shows a personal-mode switch hint when the user belongs to a team in Personal mode', async () => {
    getAppOrgContext.mockResolvedValue({ user: { id: 'agent_1' }, org: null });
    listMembershipsForUser.mockResolvedValue([
      { org: { name: 'Palermo Brokers' }, role: 'agent' },
    ]);

    const html = await renderPage();
    expect(html).toContain('Palermo Brokers');
    expect(html).toContain('personalModeHint.body');
    expect(html).not.toContain('data-testid="create-team-form"');
  });

  it('renders the member view for an agent: usage counters, teammates roster, availability, leave button', async () => {
    getAppOrgContext.mockResolvedValue({
      user: { id: 'agent_1' },
      org: {
        org: { id: 'org_1', name: 'Palermo Brokers', ownerUserId: OWNER },
        role: 'agent',
        membership: {
          monthlyVideoCap: 10,
          monthlyMessageCap: null,
          monthlyTouchupCap: 5,
          acceptingLeads: true,
        },
      },
    });
    listTeammates.mockResolvedValue([
      { userId: OWNER, name: 'Ana Owner', role: 'manager', isOwner: true },
      { userId: 'agent_1', name: 'Diego Agent', role: 'agent', isOwner: false },
    ]);

    const html = await renderPage();
    expect(html).toContain('Palermo Brokers');
    expect(html).toContain('memberView.usageTitle');
    expect(html).toContain('Ana Owner');
    expect(html).toContain('Diego Agent');
    expect(html).toContain('data-testid="availability-toggle"');
    expect(html).toContain('data-testid="leave-team"');
    expect(html).not.toContain('data-testid="invite-form"');
  });

  it('renders owner/manager controls with seatBillingOn=false and over-cap notice when seats > MAX_TEAM_MEMBERS', async () => {
    maxTeamMembers.mockReturnValue(2);
    getAppOrgContext.mockResolvedValue({
      user: { id: OWNER },
      org: {
        org: { id: 'org_1', name: 'Palermo Brokers', ownerUserId: OWNER },
        role: 'manager',
        membership: { acceptingLeads: true },
      },
    });
    getTeamOverview.mockResolvedValue(
      overview({
        seats: 3,
        members: [
          {
            userId: OWNER,
            name: 'Ana Owner',
            email: 'ana@br.com',
            role: 'manager',
            isOwner: true,
            caps: { video: null, message: null, touchup: null },
            usage: { video: 0, message: 0, touchup: 0 },
            activity: { activeListings: 2, leads: 1 },
          },
          {
            userId: 'agent_1',
            name: 'Diego Agent',
            email: 'diego@br.com',
            role: 'agent',
            isOwner: false,
            caps: { video: 10, message: null, touchup: null },
            usage: { video: 1, message: 0, touchup: 0 },
            activity: { activeListings: 1, leads: 0 },
          },
        ],
        pendingInvites: [
          { id: 'inv_1', email: 'new@br.com', role: 'agent', expiresAt: new Date('2026-12-01') },
        ],
      }),
    );

    const html = await renderPage();
    expect(html).toContain('data-testid="company-profile-form"');
    expect(html).toContain('data-testid="visibility-toggles"');
    expect(html).toContain('data-testid="team-over-cap-notice"');
    expect(html).toContain('data-testid="member-row"');
    expect(html).toContain('data-testid="invite-form"');
    expect(html).toContain('data-testid="revoke"');
    expect(inviteFormProps.last?.seatBillingOn).toBe(false);
    expect(inviteFormProps.last?.canManageManagers).toBe(true);
  });

  it('omits the over-cap notice when seats are within MAX_TEAM_MEMBERS', async () => {
    maxTeamMembers.mockReturnValue(10);
    getAppOrgContext.mockResolvedValue({
      user: { id: OWNER },
      org: {
        org: { id: 'org_1', name: 'Palermo Brokers', ownerUserId: OWNER },
        role: 'manager',
        membership: { acceptingLeads: true },
      },
    });
    getTeamOverview.mockResolvedValue(overview({ seats: 3 }));

    const html = await renderPage();
    expect(html).not.toContain('data-testid="team-over-cap-notice"');
  });

  it('renders a read-only view for a viewer: no invite form, no interactive rows', async () => {
    getAppOrgContext.mockResolvedValue({
      user: { id: 'viewer_1' },
      org: {
        org: { id: 'org_1', name: 'Palermo Brokers', ownerUserId: OWNER },
        role: 'viewer',
        membership: { acceptingLeads: false },
      },
    });
    getTeamOverview.mockResolvedValue(overview());

    const html = await renderPage();
    expect(html).toContain('Ana Owner');
    expect(html).not.toContain('data-testid="invite-form"');
    expect(html).not.toContain('data-testid="member-row"');
    expect(html).not.toContain('data-testid="company-profile-form"');
  });
});

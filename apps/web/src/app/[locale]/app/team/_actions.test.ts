import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─────────────────────────────────────────────────────────────────────────────
// inviteMemberAction — invitation-email wiring (Teams v2 · Tier 1 · Feature 2).
//
// These tests pin the BEST-EFFORT contract: after the token is minted we email
// the invitee a join link, but a send failure must NEVER fail the invite (the
// manual copy-link is the guaranteed fallback). We mock every dependency so the
// action runs without a DB — the invite here is exercised at the unit level.
// ─────────────────────────────────────────────────────────────────────────────

const requireManagerMock = vi.hoisted(() => vi.fn());
const inviteToOrganizationMock = vi.hoisted(() => vi.fn());
const countActiveMembersMock = vi.hoisted(() => vi.fn());
const seatCapForOwnerMock = vi.hoisted(() => vi.fn());
const notifyInvitationMock = vi.hoisted(() => vi.fn());
const ensureUserMock = vi.hoisted(() => vi.fn());
const setActiveOrgMock = vi.hoisted(() => vi.fn());
const changeMemberRoleMock = vi.hoisted(() => vi.fn());
const setMemberCapsMock = vi.hoisted(() => vi.fn());
const offboardOrganizationMemberMock = vi.hoisted(() => vi.fn());
/**
 * Resolves the target-member role load shared by the changeRoleAction demotion
 * gate and the removeMemberAction peer-manager gate.
 */
const dbSelectWhereMock = vi.hoisted(() => vi.fn());
const UnauthenticatedError = vi.hoisted(
  () =>
    class UnauthenticatedError extends Error {
      constructor() {
        super('unauthenticated');
        this.name = 'UnauthenticatedError';
      }
    },
);

const OrgError = vi.hoisted(
  () =>
    class OrgError extends Error {
      constructor(
        message: string,
        public readonly code: string,
      ) {
        super(message);
        this.name = 'OrgError';
      }
    },
);
const InvitationError = vi.hoisted(
  () =>
    class InvitationError extends Error {
      constructor(
        message: string,
        public readonly code: string,
      ) {
        super(message);
        this.name = 'InvitationError';
      }
    },
);
const ForbiddenError = vi.hoisted(
  () =>
    class ForbiddenError extends Error {
      constructor(message = 'forbidden') {
        super(message);
        this.name = 'ForbiddenError';
      }
    },
);

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/env', () => ({ env: { APP_URL: 'https://example.com' } }));
vi.mock('@/lib/ensure-user', () => ({
  ensureUser: ensureUserMock,
  UnauthenticatedError,
}));
vi.mock('@/lib/team-join', () => ({ seatCapForOwner: seatCapForOwnerMock }));
vi.mock('@/lib/seat-billing', () => ({ syncSeatQuantityForOrg: vi.fn() }));
vi.mock('@/lib/subscription-access', () => ({
  getSubscriptionAccess: vi.fn(async () => ({
    hasAccess: true,
    plan: 'pro',
    status: 'active',
    billingInterval: 'month',
    stripeSubscriptionId: 'sub_live',
    authorizedExternallyBilled: false,
    accessSource: 'subscription',
  })),
}));
vi.mock('@/lib/team-policy', () => ({
  maxTeamMembers: vi.fn(() => 50),
  resolveTeamPolicyFromAccess: vi.fn(() => ({
    canCreate: true,
    selfServe: true,
    maxMembers: 10,
    fallback: null,
  })),
}));
vi.mock('@/lib/org-context', () => ({
  requireManager: requireManagerMock,
  ForbiddenError,
}));
// Real appLink so the join-URL base + locale-prefixing is exercised end to end.
vi.mock('@reeltor/storage-notify/notify', () => ({
  notifyInvitation: notifyInvitationMock,
  appLink: (base: string, locale: string | null, path: string) =>
    locale === 'en' || locale === 'es-AR' || locale === 'pt-BR'
      ? `${base}/${locale}${path}`
      : `${base}${path}`,
}));
vi.mock('@reeltor/db', () => ({
  db: {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: (...args: unknown[]) => dbSelectWhereMock(...args),
      })),
    })),
  },
  organizations: {},
  orgInvitations: {},
  orgMembers: { role: 'role', orgId: 'orgId', userId: 'userId', status: 'status' },
  getOrgContext: vi.fn(),
  getSetting: vi.fn(async () => undefined),
  acceptInvitation: vi.fn(),
  changeMemberRole: changeMemberRoleMock,
  countActiveMembers: countActiveMembersMock,
  createOrganization: vi.fn(),
  inviteToOrganization: inviteToOrganizationMock,
  offboardOrganizationMember: offboardOrganizationMemberMock,
  reassignAllFromAgent: vi.fn(),
  setActiveOrg: setActiveOrgMock,
  setMemberCaps: setMemberCapsMock,
  OrgError,
  InvitationError,
}));

import {
  changeRoleAction,
  inviteMemberAction,
  removeMemberAction,
  setCapsAction,
  switchActiveOrgAction,
} from './_actions';

// UUIDs: setCapsAction / changeRoleAction validate userId with z.string().guid().
const OWNER = '00000000-0000-4000-8000-000000000001';
const MANAGER = {
  id: '00000000-0000-4000-8000-000000000002',
  name: 'Mateo',
  locale: 'es-AR',
} as const;
const PEER_MANAGER_ID = '00000000-0000-4000-8000-000000000003';
const AGENT_ID = '00000000-0000-4000-8000-000000000004';
const ORG_ID = '00000000-0000-4000-8000-0000000000aa';

beforeEach(() => {
  vi.clearAllMocks();
  requireManagerMock.mockResolvedValue({
    user: MANAGER,
    org: { org: { id: ORG_ID, name: 'Palermo Realty', ownerUserId: OWNER } },
  });
  seatCapForOwnerMock.mockResolvedValue(10);
  countActiveMembersMock.mockResolvedValue(1);
  inviteToOrganizationMock.mockResolvedValue({
    token: 'tok_abc123',
    email: 'agent@brokerage.com',
    role: 'agent',
  });
  notifyInvitationMock.mockResolvedValue({ sent: true });
  ensureUserMock.mockResolvedValue(MANAGER);
  changeMemberRoleMock.mockResolvedValue(undefined);
  setMemberCapsMock.mockResolvedValue(undefined);
  offboardOrganizationMemberMock.mockResolvedValue({ reassigned: null });
  // Default target load: active agent (demotion gate does not fire).
  dbSelectWhereMock.mockResolvedValue([{ role: 'agent' }]);
});

describe('team actions · authority failures return a typed ActionResult', () => {
  // A manager demoted (or removed) while their Team page is open clicks Invite:
  // requireManager() throws ForbiddenError. That must come back as the
  // localized `forbidden` code, not an unhandled server-action error digest.
  it('inviteMemberAction maps a mid-session demotion to `forbidden`', async () => {
    requireManagerMock.mockRejectedValueOnce(
      new ForbiddenError('manager role required'),
    );

    await expect(
      inviteMemberAction({ email: 'agent@brokerage.com', role: 'agent' }),
    ).resolves.toEqual({ ok: false, error: 'forbidden' });
    expect(inviteToOrganizationMock).not.toHaveBeenCalled();
    expect(notifyInvitationMock).not.toHaveBeenCalled();
  });

  // A still-valid JWT whose user row is gone (deleted/purged account).
  it('inviteMemberAction maps a stale session to `unauthorized`', async () => {
    requireManagerMock.mockRejectedValueOnce(new UnauthenticatedError());

    await expect(
      inviteMemberAction({ email: 'agent@brokerage.com', role: 'agent' }),
    ).resolves.toEqual({ ok: false, error: 'unauthorized' });
    expect(inviteToOrganizationMock).not.toHaveBeenCalled();
  });

  it('switchActiveOrgAction maps a stale session to `unauthorized`', async () => {
    ensureUserMock.mockRejectedValueOnce(new UnauthenticatedError());

    await expect(
      switchActiveOrgAction({ orgId: null }),
    ).resolves.toEqual({ ok: false, error: 'unauthorized' });
    expect(setActiveOrgMock).not.toHaveBeenCalled();
  });

  it('re-throws a non-authority failure so Sentry still sees it', async () => {
    const boom = new Error('connection terminated unexpectedly');
    requireManagerMock.mockRejectedValueOnce(boom);

    await expect(
      inviteMemberAction({ email: 'agent@brokerage.com', role: 'agent' }),
    ).rejects.toBe(boom);
  });
});

describe('inviteMemberAction · invitation email', () => {
  it('emails the invitee with the right joinUrl + orgName and returns the token', async () => {
    const res = await inviteMemberAction({
      email: 'agent@brokerage.com',
      role: 'agent',
    });

    // emailSent reflects the successful send so the UI can honestly toast
    // "we emailed a join link".
    expect(res).toEqual({
      ok: true,
      inviteToken: 'tok_abc123',
      emailSent: true,
    });
    expect(notifyInvitationMock).toHaveBeenCalledTimes(1);
    expect(notifyInvitationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'agent@brokerage.com',
        orgName: 'Palermo Realty',
        inviterName: 'Mateo',
        role: 'agent',
        locale: 'es-AR',
        // Join URL is built off env.APP_URL, locale-prefixed, with the token.
        joinUrl:
          'https://example.com/es-AR/app/team/join?token=tok_abc123',
      }),
    );
  });

  it('STILL returns the token when notifyInvitation throws (best-effort send)', async () => {
    notifyInvitationMock.mockRejectedValue(new Error('resend down'));

    const res = await inviteMemberAction({
      email: 'agent@brokerage.com',
      role: 'agent',
    });

    // The invite must succeed even though the email failed: the manual link is
    // the guaranteed fallback. emailSent is false so the UI won't claim delivery.
    expect(res).toEqual({
      ok: true,
      inviteToken: 'tok_abc123',
      emailSent: false,
    });
    expect(notifyInvitationMock).toHaveBeenCalledTimes(1);
  });

  it('returns emailSent:false (never claims delivery) when Resend is unconfigured', async () => {
    // notifyInvitation resolves { sent:false, skipped:'no_client' } WITHOUT
    // throwing when Resend is unset — the try/catch never fires, so emailSent
    // must still be false so the toast falls back to the copy-link variant.
    notifyInvitationMock.mockResolvedValue({ sent: false, skipped: 'no_client' });

    const res = await inviteMemberAction({
      email: 'agent@brokerage.com',
      role: 'agent',
    });

    expect(res).toEqual({
      ok: true,
      inviteToken: 'tok_abc123',
      emailSent: false,
    });
    expect(notifyInvitationMock).toHaveBeenCalledTimes(1);
  });

  it('returns emailSent:false (never claims delivery) when the log provider only printed the link', async () => {
    // notifyInvitation resolves { sent:false, skipped:'no_client' } WITHOUT
    // throwing when Resend is unset — the try/catch never fires, so emailSent
    // must still be false so the toast falls back to the copy-link variant.
    notifyInvitationMock.mockResolvedValue({ sent: true, provider: 'log' });

    const res = await inviteMemberAction({
      email: 'agent@brokerage.com',
      role: 'agent',
    });

    expect(res).toEqual({
      ok: true,
      inviteToken: 'tok_abc123',
      emailSent: false,
    });
    expect(notifyInvitationMock).toHaveBeenCalledTimes(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// H2 / M1 — Team RBAC (pre-launch hardening task 2.3)
//
// H2: a non-owner manager sits inside their own governance boundary and can
//     set null (uncapped) on themselves, draining the org shared credit pool.
// M1: promotion to manager is owner-only, but demotion of a peer manager is
//     not — a manager can demote every peer and become the sole manager.
// ─────────────────────────────────────────────────────────────────────────────

describe('setCapsAction · cannot uncap self (H2)', () => {
  it('rejects a non-owner manager raising/clearing their own caps', async () => {
    const res = await setCapsAction({
      userId: MANAGER.id,
      video: null,
      message: null,
      touchup: null,
    });

    expect(res).toEqual({ ok: false, error: 'cannot_cap_self' });
    expect(setMemberCapsMock).not.toHaveBeenCalled();
  });

  it('still lets a non-owner manager set caps on another member', async () => {
    const res = await setCapsAction({
      userId: AGENT_ID,
      video: 5,
    });

    expect(res).toEqual({ ok: true });
    expect(setMemberCapsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: ORG_ID,
        userId: AGENT_ID,
        actorUserId: MANAGER.id,
        caps: expect.objectContaining({ video: 5 }),
      }),
    );
  });
});

describe('changeRoleAction · cannot demote peer managers (M1)', () => {
  it('rejects a non-owner manager demoting a peer manager', async () => {
    dbSelectWhereMock.mockResolvedValue([{ role: 'manager' }]);

    const res = await changeRoleAction({
      userId: PEER_MANAGER_ID,
      role: 'agent',
    });

    expect(res).toEqual({ ok: false, error: 'owner_only' });
    expect(changeMemberRoleMock).not.toHaveBeenCalled();
  });

  it('still lets a non-owner manager move agent ↔ viewer', async () => {
    dbSelectWhereMock.mockResolvedValue([{ role: 'agent' }]);

    const res = await changeRoleAction({
      userId: AGENT_ID,
      role: 'viewer',
    });

    expect(res).toEqual({ ok: true });
    expect(changeMemberRoleMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: ORG_ID,
        userId: AGENT_ID,
        role: 'viewer',
        actorUserId: MANAGER.id,
      }),
    );
  });

  it('lets the owner demote a manager', async () => {
    requireManagerMock.mockResolvedValue({
      user: { id: OWNER, name: 'Owner', locale: 'en' },
      org: { org: { id: ORG_ID, name: 'Palermo Realty', ownerUserId: OWNER } },
    });
    dbSelectWhereMock.mockResolvedValue([{ role: 'manager' }]);

    const res = await changeRoleAction({
      userId: PEER_MANAGER_ID,
      role: 'agent',
    });

    expect(res).toEqual({ ok: true });
    expect(changeMemberRoleMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: PEER_MANAGER_ID,
        role: 'agent',
        actorUserId: OWNER,
      }),
    );
  });
});

// M1 parity: removal is strictly more destructive than the demotion gated
// above, so a non-owner manager must not be able to delete a peer manager
// either. The db layer is the real fence; this fast path only exists so the UI
// gets the localized `owner_only` instead of a generic OrgError surface.
describe('removeMemberAction · cannot remove peer managers (M1)', () => {
  it('rejects a non-owner manager removing a peer manager', async () => {
    dbSelectWhereMock.mockResolvedValue([{ role: 'manager' }]);

    const res = await removeMemberAction({ userId: PEER_MANAGER_ID });

    expect(res).toEqual({ ok: false, error: 'owner_only' });
    expect(offboardOrganizationMemberMock).not.toHaveBeenCalled();
  });

  it('still lets a non-owner manager remove an agent', async () => {
    dbSelectWhereMock.mockResolvedValue([{ role: 'agent' }]);

    const res = await removeMemberAction({ userId: AGENT_ID });

    expect(res).toEqual({ ok: true });
    expect(offboardOrganizationMemberMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: ORG_ID,
        memberUserId: AGENT_ID,
        actorUserId: MANAGER.id,
      }),
    );
  });

  it('lets the owner remove a manager', async () => {
    requireManagerMock.mockResolvedValue({
      user: { id: OWNER, name: 'Owner', locale: 'en' },
      org: { org: { id: ORG_ID, name: 'Palermo Realty', ownerUserId: OWNER } },
    });
    dbSelectWhereMock.mockResolvedValue([{ role: 'manager' }]);

    const res = await removeMemberAction({ userId: PEER_MANAGER_ID });

    expect(res).toEqual({ ok: true });
    expect(offboardOrganizationMemberMock).toHaveBeenCalledWith(
      expect.objectContaining({
        memberUserId: PEER_MANAGER_ID,
        actorUserId: OWNER,
      }),
    );
  });

  // The db layer lets a manager leave on their own (selfLeave), so the fast
  // path must not be stricter than the fence it front-runs.
  it('still lets a non-owner manager remove themselves', async () => {
    dbSelectWhereMock.mockResolvedValue([{ role: 'manager' }]);

    const res = await removeMemberAction({ userId: MANAGER.id });

    expect(res).toEqual({ ok: true });
    expect(offboardOrganizationMemberMock).toHaveBeenCalledWith(
      expect.objectContaining({
        memberUserId: MANAGER.id,
        actorUserId: MANAGER.id,
      }),
    );
  });
});

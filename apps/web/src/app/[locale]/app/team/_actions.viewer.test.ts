import { beforeEach, describe, expect, it, vi } from 'vitest';

const assertNotViewerMock = vi.hoisted(() => vi.fn());
const seatCapMock = vi.hoisted(() => vi.fn());
const createOrganizationMock = vi.hoisted(() => vi.fn());
const revalidatePathMock = vi.hoisted(() => vi.fn());
const ViewerReadOnlyError = vi.hoisted(
  () => class ViewerReadOnlyError extends Error {},
);

vi.mock('next/cache', () => ({ revalidatePath: (...args: unknown[]) => revalidatePathMock(...args) }));
vi.mock('@/lib/ensure-user', () => ({ ensureUser: vi.fn().mockResolvedValue({ id: 'viewer-1' }) }));
vi.mock('@/lib/org-context', () => ({
  assertNotViewer: (...args: unknown[]) => assertNotViewerMock(...args),
  ViewerReadOnlyError,
  ForbiddenError: class ForbiddenError extends Error {},
  requireManager: vi.fn(),
}));
vi.mock('@/lib/team-join', () => ({ seatCapForOwner: (...args: unknown[]) => seatCapMock(...args) }));
vi.mock('@/lib/subscription-access', () => ({
  getSubscriptionAccess: (...args: unknown[]) => seatCapMock(...args),
}));
vi.mock('@/lib/team-policy', () => ({ resolveTeamPolicyFromAccess: vi.fn() }));
vi.mock('@/lib/seat-billing', () => ({ syncSeatQuantityForOrg: vi.fn() }));
vi.mock('@/env', () => ({ env: { APP_URL: 'https://reeltor.test' } }));
vi.mock('@reeltor/storage-notify/notify', () => ({ appLink: vi.fn(), notifyInvitation: vi.fn() }));
vi.mock('@reeltor/db', () => ({
  acceptInvitation: vi.fn(),
  changeMemberRole: vi.fn(),
  countActiveMembers: vi.fn(),
  createOrganization: (...args: unknown[]) => createOrganizationMock(...args),
  db: {},
  getOrgContext: vi.fn(),
  InvitationError: class InvitationError extends Error {},
  inviteToOrganization: vi.fn(),
  offboardOrganizationMember: vi.fn(),
  OrgError: class OrgError extends Error {},
  organizations: {},
  orgInvitations: {},
  orgMembers: {},
  setActiveOrg: vi.fn(),
  setMemberCaps: vi.fn(),
  validateCompanyName: (name: string) => name.trim(),
  validateBrandName: vi.fn(),
  revokeInvitation: vi.fn(),
}));

import { createTeamAction } from './_actions';

describe('createTeamAction Viewer authority', () => {
  beforeEach(() => {
    assertNotViewerMock.mockReset();
    seatCapMock.mockReset();
    createOrganizationMock.mockReset();
    revalidatePathMock.mockReset();
  });

  it('denies before entitlement reads, organization creation, or cache mutation', async () => {
    assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());

    await expect(createTeamAction({ name: 'Second Team' })).resolves.toEqual({
      ok: false,
      error: 'viewer_read_only',
    });
    expect(seatCapMock).not.toHaveBeenCalled();
    expect(createOrganizationMock).not.toHaveBeenCalled();
    expect(revalidatePathMock).not.toHaveBeenCalled();
  });
});

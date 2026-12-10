import { beforeEach, describe, it, expect, vi } from 'vitest';

const updateSet = vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) });
const getAppAccessMock = vi.hoisted(() => vi.fn());
const redirectMock = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error('NEXT_REDIRECT');
  }),
);
vi.mock('@/lib/ensure-user', () => ({ ensureUser: vi.fn().mockResolvedValue({ id: 'owner1' }) }));
vi.mock('@/lib/team-access', () => ({
  getAppAccess: getAppAccessMock,
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: redirectMock }));
vi.mock('@reeltor/db', async () => {
  const actual = await vi.importActual<any>('@reeltor/db');
  return {
    ...actual,
    // assertNotViewer() resolves the org context; return null so the solo-user
    // fixture (fake id) never runs a live users.active_org_id query.
    getOrgContext: async () => null,
    resolveWorkspaceScope: async (userId: string) => ({
      kind: 'personal' as const,
      userId,
    }),
    db: {
      select: () => ({ from: () => ({ where: () => ({ limit: () => [{ id: 'l1' }] }) }) }),
      update: () => ({ set: updateSet }),
    },
  };
});

import { setRentalRequirementsAction } from './_actions';

describe('setRentalRequirementsAction', () => {
  beforeEach(() => {
    updateSet.mockClear();
    redirectMock.mockClear();
    getAppAccessMock.mockReset();
    getAppAccessMock.mockResolvedValue({
      hasAccess: true,
      status: 'active',
      plan: 'solo',
    });
  });

  it('persists rental requirements for an owned listing', async () => {
    await setRentalRequirementsAction('en', 'l1', { incomeMultiple: 3 });
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        rentalRequirements: { incomeMultiple: 3 },
        updatedAt: expect.any(Date),
      }),
    );
  });

  it('clears rental requirements when value is null', async () => {
    await setRentalRequirementsAction('en', 'l1', null);
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        rentalRequirements: null,
        updatedAt: expect.any(Date),
      }),
    );
  });

  it('rejects out-of-range incomeMultiple (does not write)', async () => {
    await setRentalRequirementsAction('en', 'l1', { incomeMultiple: 99 });
    expect(updateSet).not.toHaveBeenCalled();
  });

  it('rejects malformed garbage shape (does not write)', async () => {
    await setRentalRequirementsAction('en', 'l1', { incomeMultiple: 'three' } as any);
    expect(updateSet).not.toHaveBeenCalled();
  });

  it('slices otherConditions to 500 chars on write', async () => {
    const longText = 'x'.repeat(600);
    await setRentalRequirementsAction('en', 'l1', { otherConditions: longText });
    const call = updateSet.mock.calls[0]?.[0] as { rentalRequirements?: { otherConditions?: string } } | undefined;
    expect(call?.rentalRequirements?.otherConditions).toHaveLength(500);
  });
});

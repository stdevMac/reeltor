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
      select: () => ({ from: () => ({ where: () => ({ limit: () => [{ id: 'l1', acceptsViewings: false }] }) }) }),
      update: () => ({ set: updateSet }),
    },
  };
});

import { setAcceptsViewingsAction } from './_actions';

describe('setAcceptsViewingsAction', () => {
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

  it('updates acceptsViewings for an owned listing', async () => {
    await setAcceptsViewingsAction('en', 'l1', true);
    expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ acceptsViewings: true }));
  });
});

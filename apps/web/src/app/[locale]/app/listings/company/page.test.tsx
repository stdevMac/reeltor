import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The route guard is: getVisibleScope().canSeeAll (true only for managers /
// viewers of an active org). These tests drive that predicate through the real
// page component and assert the manager/viewer path renders while the agent /
// solo path hits notFound().

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('notFound() called');
  },
}));

vi.mock('next-intl/server', () => ({
  setRequestLocale: vi.fn(),
  getTranslations:
    async ({ namespace }: { namespace?: string } = {}) =>
    (key: string, vars?: Record<string, unknown>) =>
      vars
        ? `${namespace}.${key}(${JSON.stringify(vars)})`
        : `${namespace}.${key}`,
}));

const getVisibleScope = vi.fn();
vi.mock('@/lib/org-context', () => ({
  getVisibleScope: () => getVisibleScope(),
}));

const listListingsForUsers = vi.fn();
vi.mock('@reeltor/listings', () => ({
  listListingsForUsers: (scope: unknown) => listListingsForUsers(scope),
  getCoverPhotos: async () => ({}),
}));

vi.mock('@reeltor/storage-notify/r2', () => ({
  publicDownload: async () => 'https://cdn.example.com/cover.jpg',
}));

// The owner-name join reads users + agentProfile. A single chainable stub that
// resolves to [] is enough — the roster still renders (owner name falls back to
// the '·' placeholder), which is orthogonal to the guard under test.
vi.mock('@reeltor/db', () => {
  const chain = {
    from: () => chain,
    leftJoin: () => chain,
    where: async () => [],
  };
  return {
    db: { select: () => chain },
    users: { id: 'users.id' },
    agentProfile: { userId: 'agentProfile.userId' },
  };
});

vi.mock('@/lib/format-price', () => ({
  formatPrice: () => 'USD 100,000',
}));

vi.mock('../../../_components/status-badge', () => ({
  StatusBadge: ({ label }: { label: string }) => label,
}));

import CompanyListingsPage from './page';

const params = Promise.resolve({ locale: 'en' });

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Company listings page guard', () => {
  it('renders the roster for a manager (canSeeAll) scoped to the org member set', async () => {
    getVisibleScope.mockResolvedValue({
      user: { id: 'mgr' },
      org: { role: 'manager' },
      canSeeAll: true,
      scope: {
        kind: 'organization',
        orgId: 'org-1',
        actorUserId: 'mgr',
        role: 'manager',
      },
    });
    listListingsForUsers.mockResolvedValue([
      {
        id: 'l1',
        userId: 'agent-1',
        slug: 'unit-a',
        status: 'active',
        addressFull: '742 Evergreen',
        addressPublicPart: 'Palermo',
        priceCents: 10_000_000,
        currency: 'USD',
        isSample: false,
      },
    ]);

    const markup = renderToStaticMarkup(await CompanyListingsPage({ params }));
    // Scope was resolved from the caller's OWN member set, not a hardcoded id.
    expect(listListingsForUsers).toHaveBeenCalledWith({
      kind: 'organization',
      orgId: 'org-1',
      actorUserId: 'mgr',
      role: 'manager',
    });
    expect(markup).toContain('listings.company.title');
    expect(markup).toContain('Palermo');
  });

  it('renders for a viewer (also canSeeAll)', async () => {
    getVisibleScope.mockResolvedValue({
      user: { id: 'viewer' },
      org: { role: 'viewer' },
      canSeeAll: true,
      scope: {
        kind: 'organization',
        orgId: 'org-1',
        actorUserId: 'viewer',
        role: 'viewer',
      },
    });
    listListingsForUsers.mockResolvedValue([]);

    const markup = renderToStaticMarkup(await CompanyListingsPage({ params }));
    expect(listListingsForUsers).toHaveBeenCalledWith({
      kind: 'organization',
      orgId: 'org-1',
      actorUserId: 'viewer',
      role: 'viewer',
    });
    expect(markup).toContain('listings.company.empty');
  });

  it('notFounds an agent member (canSeeAll false) and never queries listings', async () => {
    getVisibleScope.mockResolvedValue({
      user: { id: 'agent' },
      org: { role: 'agent' },
      canSeeAll: false,
      scope: {
        kind: 'organization',
        orgId: 'org-1',
        actorUserId: 'agent',
        role: 'agent',
      },
    });

    await expect(CompanyListingsPage({ params })).rejects.toThrow(
      'notFound() called',
    );
    expect(listListingsForUsers).not.toHaveBeenCalled();
  });

  it('notFounds a solo user (no org, canSeeAll false)', async () => {
    getVisibleScope.mockResolvedValue({
      user: { id: 'solo' },
      org: null,
      canSeeAll: false,
      scope: { kind: 'personal', userId: 'solo' },
    });

    await expect(CompanyListingsPage({ params })).rejects.toThrow(
      'notFound() called',
    );
    expect(listListingsForUsers).not.toHaveBeenCalled();
  });
});

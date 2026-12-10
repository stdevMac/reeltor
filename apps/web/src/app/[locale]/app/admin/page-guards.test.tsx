import { beforeEach, describe, expect, it, vi } from 'vitest';

const dbSpies = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  queryRevenueSummary: vi.fn(),
  queryCommandCenterMetrics: vi.fn(),
  queryAuditLog: vi.fn(),
  selectWhere: vi.fn(),
  orderLimit: vi.fn(),
  queryFunnelSummary: vi.fn(),
  queryFailedVideos: vi.fn(),
  queryStuckVideos: vi.fn(),
  queryWhatsappHealth: vi.fn(),
  queryUserDirectory: vi.fn(),
  queryUserDetail: vi.fn(),
  getAdminOrganizationDetail: vi.fn(),
}));

vi.mock('@/lib/admin', () => ({
  requireAdmin: dbSpies.requireAdmin,
}));

vi.mock('@reeltor/db', () => ({
  queryRevenueSummary: dbSpies.queryRevenueSummary,
  queryCommandCenterMetrics: dbSpies.queryCommandCenterMetrics,
  queryAuditLog: dbSpies.queryAuditLog,
  queryFunnelSummary: dbSpies.queryFunnelSummary,
  queryFailedVideos: dbSpies.queryFailedVideos,
  queryStuckVideos: dbSpies.queryStuckVideos,
  queryWhatsappHealth: dbSpies.queryWhatsappHealth,
  queryUserDirectory: dbSpies.queryUserDirectory,
  queryUserDetail: dbSpies.queryUserDetail,
  getAdminOrganizationDetail: dbSpies.getAdminOrganizationDetail,
  db: {
    select: () => ({
      from: () => ({
        where: dbSpies.selectWhere,
        orderBy: () => ({ limit: dbSpies.orderLimit }),
      }),
    }),
    delete: () => ({ where: () => ({ returning: async () => [] }) }),
  },
  subscriptions: { compedUntil: 'comped_until', plan: 'plan' },
  adminAuditLog: {
    id: 'id',
    actorEmail: 'actor_email',
    action: 'action',
    targetType: 'target_type',
    targetId: 'target_id',
    metadata: 'metadata',
    createdAt: 'created_at',
  },
  users: { email: 'email', id: 'id' },
  UNIT_COGS_USD: { video: 3.6, message: 0.01, touchup: 0.2, post: 0.01 },
  PLAN_ALLOWANCES: {
    solo: { messages: 800, videos: 2, touchups: 25, posts: 30 },
    pro: { messages: 3000, videos: 8, touchups: 80, posts: 150 },
  },
}));

vi.mock('drizzle-orm', () => ({
  desc: vi.fn(() => 'desc-clause'),
  gt: vi.fn(() => 'gt-clause'),
  sql: vi.fn(() => 'now'),
  like: vi.fn(() => 'like-clause'),
}));

vi.mock('next-intl/server', () => ({
  setRequestLocale: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('notFound');
  }),
  useRouter: () => ({ refresh: vi.fn() }),
}));

import * as AdminOverview from './page';
import * as AdminAudit from './audit/page';
import * as AdminOps from './ops/page';
import * as AdminUsers from './users/page';
import * as AdminUserDetail from './users/[id]/page';
import * as AdminOrganizationDetail from './organizations/[id]/page';

const baseSummary = {
  since: null,
  mrr: 118,
  arr: 1416,
  activeByPlan: { solo: 2, pro: 0, custom: 0 },
  trialing: 0,
  pastDue: 0,
  customAmountUnset: 0,
  newInWindow: 0,
  churnedInWindow: 0,
  cogs: 12,
};

const detail = {
  id: 'u1',
  email: 'agent@example.com',
  createdAt: new Date('2026-06-01T00:00:00Z'),
  subscription: null,
  credits: { video: 0, message: 0, touchup: 0, post: 0 },
  personalBalances: { video: 0, message: 0, touchup: 0, post: 0 },
  personalActivity: {
    listings: 0,
    videos: 0,
    failedVideos: 0,
    conversations: 0,
    leads: 0,
    qualifiedLeads: 0,
    marketingPosts: 0,
    viewings: 0,
    pendingViewings: 0,
  },
  organization: null,
  recentLedger: [],
  recentVideos: [],
  recentAudit: [],
  counts: {
    listings: 0,
    videos: 0,
    failedVideos: 0,
    conversations: 0,
    leads: 0,
    qualifiedLeads: 0,
    marketingPosts: 0,
    viewings: 0,
    pendingViewings: 0,
  },
  whatsapp: null,
};

function expectNoAdminDataQueries() {
  expect(dbSpies.queryRevenueSummary).not.toHaveBeenCalled();
  expect(dbSpies.queryCommandCenterMetrics).not.toHaveBeenCalled();
  expect(dbSpies.queryAuditLog).not.toHaveBeenCalled();
  expect(dbSpies.selectWhere).not.toHaveBeenCalled();
  expect(dbSpies.orderLimit).not.toHaveBeenCalled();
  expect(dbSpies.queryFunnelSummary).not.toHaveBeenCalled();
  expect(dbSpies.queryFailedVideos).not.toHaveBeenCalled();
  expect(dbSpies.queryStuckVideos).not.toHaveBeenCalled();
  expect(dbSpies.queryWhatsappHealth).not.toHaveBeenCalled();
  expect(dbSpies.queryUserDirectory).not.toHaveBeenCalled();
  expect(dbSpies.queryUserDetail).not.toHaveBeenCalled();
  expect(dbSpies.getAdminOrganizationDetail).not.toHaveBeenCalled();
}

describe('admin page guards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbSpies.requireAdmin.mockRejectedValue(new Error('notFound'));
    dbSpies.queryRevenueSummary.mockResolvedValue(baseSummary);
    dbSpies.queryCommandCenterMetrics.mockResolvedValue({
      since: null,
      users: { total: 0, newInWindow: 0, demo: 0 },
      subscriptions: { active: 0, trialing: 0, pastDue: 0, canceled: 0, compedActive: 0 },
      listings: { total: 0, newInWindow: 0, active: 0, draft: 0, published: 0, samples: 0 },
      videos: {
        total: 0,
        newInWindow: 0,
        queued: 0,
        processing: 0,
        ready: 0,
        failed: 0,
        failedInWindow: 0,
        stuck: 0,
      },
      conversations: {
        total: 0,
        newInWindow: 0,
        whatsapp: 0,
        web: 0,
        pendingContact: 0,
        awaitingOperator: 0,
      },
      messages: { inWindow: 0, inboundInWindow: 0, outboundInWindow: 0 },
      leads: { total: 0, newInWindow: 0, qualified: 0 },
      marketing: { total: 0, inWindow: 0, ready: 0, scheduled: 0, published: 0, archived: 0 },
      viewings: { total: 0, newInWindow: 0, pending: 0, confirmed: 0, upcomingConfirmed: 0, expired: 0, cancelled: 0 },
      whatsapp: { paired: 0, connected: 0, disconnected: 0, neverConnected: 0 },
    });
    dbSpies.queryAuditLog.mockResolvedValue([]);
    dbSpies.selectWhere.mockResolvedValue([]);
    dbSpies.orderLimit.mockResolvedValue([]);
    dbSpies.queryFunnelSummary.mockResolvedValue({
      counts: {},
      steps: [],
    });
    dbSpies.queryFailedVideos.mockResolvedValue([]);
    dbSpies.queryStuckVideos.mockResolvedValue([]);
    dbSpies.queryWhatsappHealth.mockResolvedValue([]);
    dbSpies.queryUserDirectory.mockResolvedValue({ rows: [], total: 0 });
    dbSpies.queryUserDetail.mockResolvedValue(detail);
    dbSpies.getAdminOrganizationDetail.mockResolvedValue(null);
  });

  it.each([
    [
      'overview',
      () =>
        AdminOverview.default({
          params: Promise.resolve({ locale: 'en' }),
          searchParams: Promise.resolve({}),
        }),
    ],
    [
      'audit',
      () => AdminAudit.default({ params: Promise.resolve({ locale: 'en' }) }),
    ],
    ['ops', () => AdminOps.default()],
    [
      'users',
      () =>
        AdminUsers.default({
          params: Promise.resolve({ locale: 'en' }),
          searchParams: Promise.resolve({}),
        }),
    ],
    [
      'user detail',
      () =>
        AdminUserDetail.default({
          params: Promise.resolve({ locale: 'en', id: 'u1' }),
        }),
    ],
    [
      'organization detail',
      () =>
        AdminOrganizationDetail.default({
          params: Promise.resolve({ locale: 'en', id: 'org-1' }),
        }),
    ],
  ])('guards %s before loading admin data', async (_name, renderPage) => {
    await expect(renderPage()).rejects.toThrow('notFound');

    expect(dbSpies.requireAdmin).toHaveBeenCalledTimes(1);
    expectNoAdminDataQueries();
  });

  it.each([
    [
      'overview',
      () =>
        AdminOverview.generateMetadata({
          params: Promise.resolve({ locale: 'en' }),
        }),
    ],
    [
      'audit',
      () =>
        AdminAudit.generateMetadata({
          params: Promise.resolve({ locale: 'en' }),
        }),
    ],
    [
      'ops',
      () =>
        AdminOps.generateMetadata({
          params: Promise.resolve({ locale: 'en' }),
        }),
    ],
    [
      'users',
      () =>
        AdminUsers.generateMetadata({
          params: Promise.resolve({ locale: 'en' }),
        }),
    ],
    [
      'user detail',
      () =>
        AdminUserDetail.generateMetadata({
          params: Promise.resolve({ locale: 'en', id: 'u1' }),
        }),
    ],
    [
      'organization detail',
      () =>
        AdminOrganizationDetail.generateMetadata({
          params: Promise.resolve({ locale: 'en', id: 'org-1' }),
        }),
    ],
  ])('guards %s metadata before returning admin titles', async (_name, loadMetadata) => {
    await expect(loadMetadata()).rejects.toThrow('notFound');

    expect(dbSpies.requireAdmin).toHaveBeenCalledTimes(1);
    expectNoAdminDataQueries();
  });

  it.each([
    [
      'overview',
      () =>
        AdminOverview.generateMetadata({
          params: Promise.resolve({ locale: 'en' }),
        }),
      'Overview · Admin',
    ],
    [
      'audit',
      () =>
        AdminAudit.generateMetadata({
          params: Promise.resolve({ locale: 'en' }),
        }),
      'Audit · Admin',
    ],
    [
      'ops',
      () =>
        AdminOps.generateMetadata({
          params: Promise.resolve({ locale: 'en' }),
        }),
      'Ops · Admin',
    ],
    [
      'users',
      () =>
        AdminUsers.generateMetadata({
          params: Promise.resolve({ locale: 'en' }),
        }),
      'Users · Admin',
    ],
    [
      'user detail',
      () =>
        AdminUserDetail.generateMetadata({
          params: Promise.resolve({ locale: 'en', id: 'u1' }),
        }),
      'User · Admin',
    ],
    [
      'organization detail',
      () =>
        AdminOrganizationDetail.generateMetadata({
          params: Promise.resolve({ locale: 'en', id: 'org-1' }),
        }),
      'Organization · Admin',
    ],
  ])('returns %s metadata after the admin check passes', async (_name, loadMetadata, title) => {
    dbSpies.requireAdmin.mockResolvedValue({ id: 'op1', email: 'op@example.com' });

    await expect(loadMetadata()).resolves.toEqual({
      title,
      robots: { index: false, follow: false },
    });

    expect(dbSpies.requireAdmin).toHaveBeenCalledTimes(1);
    expectNoAdminDataQueries();
  });
});

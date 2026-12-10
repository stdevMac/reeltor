import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

// The overview surfaces a "comp liability" pair (count of currently-comped
// accounts + an estimated monthly comp COGS) alongside MRR/ARR/COGS. M built
// the metrics data layer but did not own this page, so the wiring lives here.
// These hoisted spies let us assert the page reads + renders the comp figures
// without a live DB: `queryRevenueSummary` supplies the existing KPIs and
// `db.select()` supplies the comped-subscription rows the page derives the pair
// from.
const { queryRevenueSummary, queryCommandCenterMetrics, selectWhere } = vi.hoisted(() => ({
  queryRevenueSummary: vi.fn(),
  queryCommandCenterMetrics: vi.fn(),
  selectWhere: vi.fn(),
}));

vi.mock('@/lib/admin', () => ({
  requireAdmin: vi.fn().mockResolvedValue({ id: 'op1', email: 'op@example.com' }),
}));

vi.mock('@reeltor/db', () => ({
  queryRevenueSummary,
  queryCommandCenterMetrics,
  // select(...).from(...).where(...) → comped subscription rows
  db: {
    select: () => ({ from: () => ({ where: selectWhere }) }),
    // stubbed so the global test-setup afterEach cleanup is a no-op
    delete: () => ({ where: () => ({ returning: () => Promise.resolve([]) }) }),
  },
  subscriptions: { compedUntil: 'comped_until', plan: 'plan', status: 'status' },
  users: { email: 'email', id: 'id' },
  UNIT_COGS_USD: { video: 3.6, message: 0.01, touchup: 0.2, post: 0.01 },
  PLAN_ALLOWANCES: {
    solo: { messages: 800, videos: 2, touchups: 25, posts: 30 },
    pro: { messages: 3000, videos: 8, touchups: 80, posts: 150 },
  },
}));

vi.mock('drizzle-orm', () => ({
  gt: vi.fn(() => 'gt-clause'),
  sql: vi.fn(() => 'now'),
  like: vi.fn(() => 'like-clause'),
}));

import AdminOverviewPage from './page';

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
  compedActive: 0,
  compedCogsUsd: 0,
};

const baseCommandCenter = {
  since: null,
  users: { total: 12, newInWindow: 3, demo: 1 },
  subscriptions: { active: 4, trialing: 2, pastDue: 1, canceled: 5, compedActive: 1 },
  listings: { total: 18, newInWindow: 5, active: 9, draft: 4, published: 8, samples: 2 },
  videos: {
    total: 22,
    newInWindow: 6,
    queued: 2,
    processing: 1,
    ready: 15,
    failed: 3,
    failedInWindow: 1,
    stuck: 2,
  },
  conversations: {
    total: 30,
    newInWindow: 7,
    whatsapp: 20,
    web: 10,
    pendingContact: 4,
    awaitingOperator: 3,
  },
  messages: { inWindow: 90, inboundInWindow: 40, outboundInWindow: 50 },
  leads: { total: 14, newInWindow: 5, qualified: 6 },
  marketing: { total: 11, inWindow: 4, ready: 3, scheduled: 2, published: 5, archived: 1 },
  viewings: { total: 8, newInWindow: 2, pending: 2, confirmed: 3, upcomingConfirmed: 2, expired: 1, cancelled: 1 },
  whatsapp: { paired: 7, connected: 5, disconnected: 2, neverConnected: 1 },
};

async function renderPage() {
  const el = await AdminOverviewPage({
    params: Promise.resolve({ locale: 'en' }),
    searchParams: Promise.resolve({}),
  });
  return renderToStaticMarkup(el);
}

describe('AdminOverviewPage command center', () => {
  beforeEach(() => {
    queryRevenueSummary.mockReset();
    queryCommandCenterMetrics.mockReset();
    selectWhere.mockReset();
    queryRevenueSummary.mockResolvedValue(baseSummary);
    queryCommandCenterMetrics.mockResolvedValue(baseCommandCenter);
  });

  it('does not render commercial Stripe/comp billing metrics in OSS', async () => {
    selectWhere.mockResolvedValue([]);
    const html = await renderPage();
    expect(html).not.toMatch(/Comped accounts/i);
    expect(html).not.toMatch(/comp COGS/i);
  });

  it('renders product, ops, and customer-health metrics for the command center', async () => {
    selectWhere.mockResolvedValue([]);
    const html = await renderPage();
    expect(html).toMatch(/Command center/i);
    expect(html).toMatch(/Users/i);
    expect(html).toContain('>12<');
    expect(html).toMatch(/Video queue/i);
    expect(html).toMatch(/2 stuck/i);
    expect(html).toMatch(/Buyer conversations/i);
    expect(html).toMatch(/3 need operator/i);
    expect(html).toMatch(/Marketing/i);
    expect(html).toMatch(/Viewings/i);
    expect(html).toMatch(/WhatsApp/i);
    expect(queryCommandCenterMetrics).toHaveBeenCalled();
  });
});

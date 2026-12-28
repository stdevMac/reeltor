import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const { getAdminOrganizationDetail } = vi.hoisted(() => ({
  getAdminOrganizationDetail: vi.fn(),
}));

vi.mock('@/lib/admin', () => ({
  requireAdmin: vi.fn().mockResolvedValue({ id: 'op1', email: 'op@example.com' }),
}));

vi.mock('@/env', () => ({
  env: { NEXT_PUBLIC_SEAT_PRICE_USD: 29 },
}));

vi.mock('@reeltor/db', () => ({
  getAdminOrganizationDetail,
}));

import AdminOrganizationDetailPage from './page';

async function renderPage() {
  const el = await AdminOrganizationDetailPage({
    params: Promise.resolve({ locale: 'en', id: '4f0f5a52-6c1e-4b7a-9d53-0a1b2c3d4e5f' }),
  });
  return renderToStaticMarkup(el);
}

describe('AdminOrganizationDetailPage', () => {
  beforeEach(() => {
    getAdminOrganizationDetail.mockReset();
    getAdminOrganizationDetail.mockResolvedValue({
      id: '4f0f5a52-6c1e-4b7a-9d53-0a1b2c3d4e5f',
      name: 'Brokerage Co',
      slug: 'brokerage-co',
      brandName: null,
      createdAt: new Date('2026-06-01T00:00:00Z'),
      owner: { userId: 'owner-1', email: 'owner@example.com' },
      activeMemberCount: 3,
      activity: {
        listings: 1,
        videos: 1,
        failedVideos: 0,
        conversations: 0,
        leads: 0,
        qualifiedLeads: 0,
        marketingPosts: 0,
        viewings: 0,
        pendingViewings: 0,
      },
      members: [
        {
          userId: 'owner-1',
          email: 'owner@example.com',
          role: 'manager',
          status: 'active',
          isOwner: true,
          joinedAt: new Date('2026-06-01T00:00:00Z'),
        },
        {
          userId: 'agent-1',
          email: 'agent@example.com',
          role: 'agent',
          status: 'active',
          isOwner: false,
          joinedAt: new Date('2026-06-02T00:00:00Z'),
        },
      ],
    });
  });

  it('renders owner membership, team activity, and reciprocal user links', async () => {
    const html = await renderPage();
    expect(html).toMatch(/Brokerage Co/);
    expect(html).toMatch(/Owner &amp; membership|Owner & membership/i);
    expect(html).toMatch(/owner@example\.com/);
    expect(html).toMatch(/Active members/i);
    expect(html).toMatch(/>3</);
    expect(html).toMatch(/Team activity/i);
    expect(html).toMatch(/\/en\/app\/admin\/users\/owner-1/);
    expect(html).toMatch(/\/en\/app\/admin\/users\/agent-1/);
    expect(getAdminOrganizationDetail).toHaveBeenCalledWith('4f0f5a52-6c1e-4b7a-9d53-0a1b2c3d4e5f');
  });
});

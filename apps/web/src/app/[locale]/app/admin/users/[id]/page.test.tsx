import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const { queryUserDetail } = vi.hoisted(() => ({
  queryUserDetail: vi.fn(),
}));

vi.mock('@/lib/admin', () => ({
  requireAdmin: vi.fn().mockResolvedValue({ id: 'op1', email: 'op@example.com' }),
}));

vi.mock('@reeltor/db', () => ({
  queryUserDetail,
  db: {
    delete: () => ({ where: () => ({ returning: () => Promise.resolve([]) }) }),
  },
  users: { email: 'email', id: 'id' },
}));

vi.mock('./_components/user-actions', () => ({
  UserActions: () => <div>actions</div>,
}));

import AdminUserDetailPage from './page';

async function renderPage() {
  const el = await AdminUserDetailPage({
    params: Promise.resolve({ locale: 'en', id: '4f0f5a52-6c1e-4b7a-9d53-0a1b2c3d4e5f' }),
  });
  return renderToStaticMarkup(el);
}

describe('AdminUserDetailPage', () => {
  beforeEach(() => {
    queryUserDetail.mockReset();
    queryUserDetail.mockResolvedValue({
      id: '4f0f5a52-6c1e-4b7a-9d53-0a1b2c3d4e5f',
      email: 'agent@example.com',
      role: 'user',
      createdAt: new Date('2026-06-01T00:00:00Z'),
      personalActivity: {
        listings: 1,
        videos: 0,
        failedVideos: 0,
        conversations: 0,
        leads: 0,
        qualifiedLeads: 0,
        marketingPosts: 0,
        viewings: 0,
        pendingViewings: 0,
      },
      organization: {
        id: 'org-1',
        name: 'Brokerage Co',
        slug: 'brokerage-co',
        role: 'manager',
        membershipStatus: 'active',
        isOwner: false,
        isActiveOrg: true,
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
      },
      recentLedger: [],
      recentVideos: [
        {
          id: 'video-1',
          status: 'failed',
          error: 'Veo quota',
          createdAt: new Date('2026-06-02T00:00:00Z'),
        },
      ],
      recentAudit: [
        {
          actorEmail: 'op@example.com',
          action: 'credits.adjust',
          createdAt: new Date('2026-06-03T00:00:00Z'),
        },
      ],
      counts: {
        listings: 4,
        videos: 3,
        failedVideos: 1,
        conversations: 9,
        leads: 5,
        qualifiedLeads: 2,
        marketingPosts: 6,
        viewings: 3,
        pendingViewings: 1,
      },
      whatsapp: { connected: false, lastDisconnectReason: 'webhook_error' },
    });
  });

  it('renders the customer footprint, recent videos, and audit history', async () => {
    const html = await renderPage();
    expect(html).toMatch(/Conversations/i);
    expect(html).toMatch(/Qualified leads/i);
    expect(html).toMatch(/Marketing posts/i);
    expect(html).toMatch(/Pending viewings/i);
    expect(html).toMatch(/Recent videos/i);
    expect(html).toMatch(/Veo quota/i);
    expect(html).toMatch(/Recent admin actions/i);
    expect(html).toMatch(/credits.adjust/i);
  });

  it('renders organization lens with membership details and reciprocal org link', async () => {
    const html = await renderPage();
    expect(html).toMatch(/Brokerage Co/);
    expect(html).toMatch(/\/en\/app\/admin\/organizations\/org-1/);
    expect(html).toMatch(/Active members/i);
    expect(html).toMatch(/Personal listings/i);
    expect(html).toMatch(/Team listings/i);
  });
});

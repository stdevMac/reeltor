import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const { queryUserDirectory } = vi.hoisted(() => ({
  queryUserDirectory: vi.fn(),
}));

vi.mock('@/lib/admin', () => ({
  requireAdmin: vi.fn().mockResolvedValue({ id: 'op1', email: 'op@example.com' }),
}));

vi.mock('@reeltor/db', () => ({
  queryUserDirectory,
  db: {
    delete: () => ({ where: () => ({ returning: () => Promise.resolve([]) }) }),
  },
  users: { email: 'email', id: 'id' },
}));

import AdminUsersPage from './page';

async function renderPage() {
  const el = await AdminUsersPage({
    params: Promise.resolve({ locale: 'en' }),
    searchParams: Promise.resolve({}),
  });
  return renderToStaticMarkup(el);
}

describe('AdminUsersPage', () => {
  beforeEach(() => {
    queryUserDirectory.mockReset();
    queryUserDirectory.mockResolvedValue({
      total: 1,
      rows: [
        {
          id: 'user-1',
          email: 'agent@example.com',
          createdAt: new Date('2026-06-01T00:00:00Z'),
          plan: 'solo',
          status: 'active',
          credits: { video: 2, message: 800, touchup: 25, post: 30 },
          counts: {
            listings: 4,
            videos: 3,
            failedVideos: 1,
            conversations: 9,
            leads: 5,
          },
          whatsapp: {
            paired: true,
            connected: false,
            lastDisconnectReason: 'webhook_error',
          },
        },
      ],
    });
  });

  it('renders activity counts and WhatsApp health for each user', async () => {
    const html = await renderPage();
    expect(html).toMatch(/Activity/i);
    expect(html).toMatch(/Listings 4/i);
    expect(html).toMatch(/Videos 3/i);
    expect(html).toMatch(/1 failed/i);
    expect(html).toMatch(/Leads 5/i);
    expect(html).toMatch(/WhatsApp/i);
    expect(html).toMatch(/Disconnected/i);
    expect(html).toMatch(/webhook_error/i);
    expect(html).not.toMatch(/V \/ M \/ T \/ C \/ F \/ P/);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const { queryFailedVideos, queryStuckVideos, queryWhatsappHealth } = vi.hoisted(() => ({
  queryFailedVideos: vi.fn(),
  queryStuckVideos: vi.fn(),
  queryWhatsappHealth: vi.fn(),
}));

vi.mock('@/lib/admin', () => ({
  requireAdmin: vi.fn().mockResolvedValue({ id: 'op1', email: 'op@example.com' }),
}));

vi.mock('@reeltor/db', () => ({
  queryFailedVideos,
  queryStuckVideos,
  queryWhatsappHealth,
  readBackupHeartbeat: async () => null,
  isBackupScheduled: () => false,
  db: {
    delete: () => ({ where: () => ({ returning: () => Promise.resolve([]) }) }),
  },
  users: { email: 'email', id: 'id' },
}));

vi.mock('./_components/retry-button', () => ({
  RetryButton: ({ videoId }: { videoId: string }) => <button>retry {videoId}</button>,
}));

// The page renders the redis-archive indicator through next-intl's SERVER
// helper. Without this mock next-intl resolves its react-client stub under
// vitest and `getTranslations` throws "not supported in Client Components".
// Same shape as the sibling page tests (listings/company, team, videos): the
// key is echoed back so assertions can pin it without loading a catalogue.
vi.mock('next-intl/server', () => ({
  setRequestLocale: vi.fn(),
  getTranslations: vi.fn(
    async () =>
      (key: string, vars?: Record<string, unknown>) =>
        vars ? `${key}:${JSON.stringify(vars)}` : key,
  ),
}));

import AdminOpsPage from './page';

async function renderPage() {
  const el = await AdminOpsPage({ params: Promise.resolve({ locale: 'en' }) });
  return renderToStaticMarkup(el);
}

describe('AdminOpsPage', () => {
  beforeEach(() => {
    queryFailedVideos.mockResolvedValue([
      {
        id: 'video-1',
        userId: 'user-1',
        email: 'agent@example.com',
        status: 'failed',
        error: 'quota',
        createdAt: new Date('2026-06-01T00:00:00Z'),
      },
    ]);
    queryStuckVideos.mockResolvedValue([
      {
        id: 'video-2',
        userId: 'user-2',
        email: 'stuck@example.com',
        status: 'queued',
        error: null,
        createdAt: new Date('2026-06-01T00:00:00Z'),
      },
    ]);
    queryWhatsappHealth.mockResolvedValue([
      {
        userId: 'user-3',
        email: 'wa@example.com',
        lastConnectedAt: new Date('2026-06-01T00:00:00Z'),
        lastDisconnectReason: 'webhook_error',
      },
    ]);
  });

  it('renders ops summary counts and links affected users', async () => {
    const html = await renderPage();
    expect(html).toMatch(/Ops queue/i);
    expect(html).toMatch(/Failed videos/i);
    expect(html).toMatch(/Stuck videos/i);
    expect(html).toMatch(/WhatsApp issues/i);
    expect(html).toContain('/en/app/admin/users/user-1');
    expect(html).toContain('/en/app/admin/users/user-3');
  });

  it('offers retry only for failed videos: the API rejects any other status', async () => {
    const html = await renderPage();
    expect(html).toContain('retry video-1');
    expect(html).not.toContain('retry video-2');
    expect(html).not.toMatch(/refund/i);
  });
});

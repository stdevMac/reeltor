import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const { queryAuditLog } = vi.hoisted(() => ({ queryAuditLog: vi.fn() }));

vi.mock('@/lib/admin', () => ({
  requireAdmin: vi.fn().mockResolvedValue({ id: 'op1', email: 'op@example.com' }),
}));

vi.mock('@reeltor/db', () => ({
  queryAuditLog,
}));

import AdminAuditPage from './page';

async function renderPage(searchParams: { action?: string; targetId?: string } = {}) {
  const el = await AdminAuditPage({
    params: Promise.resolve({ locale: 'en' }),
    searchParams: Promise.resolve(searchParams),
  });
  return renderToStaticMarkup(el);
}

describe('AdminAuditPage', () => {
  beforeEach(() => {
    queryAuditLog.mockReset();
  });

  it('renders a row per audit entry with actor, action and target', async () => {
    queryAuditLog.mockResolvedValue([
      {
        id: 'a1',
        actorEmail: 'op@example.com',
        action: 'credits.grant',
        targetType: 'user',
        targetId: 'user-123',
        metadata: { kind: 'video', delta: 3 },
        createdAt: new Date('2026-06-18T10:00:00Z'),
      },
    ]);
    const html = await renderPage();
    expect(html).toContain('op@example.com');
    expect(html).toContain('credits.grant');
    expect(html).toContain('user-123');
    // metadata surfaced (some serialization of the JSON)
    expect(html).toMatch(/video|delta/);
    expect(queryAuditLog).toHaveBeenCalledWith({
      limit: 100,
      action: undefined,
      targetId: undefined,
    });
  });

  it('scrolls wide tables and truncates metadata with a full title tooltip', async () => {
    queryAuditLog.mockResolvedValue([
      {
        id: 'a1',
        actorEmail: 'op@example.com',
        action: 'credits.grant',
        targetType: 'user',
        targetId: 'user-123',
        metadata: { kind: 'video', delta: 3, note: 'long-meta-payload' },
        createdAt: new Date('2026-06-18T10:00:00Z'),
      },
    ]);
    const html = await renderPage();
    expect(html).toContain('overflow-x-auto');
    expect(html).toContain('truncate');
    expect(html).toMatch(/title="[^"]*long-meta-payload/);
  });

  it('renders an empty state when there are no audit rows', async () => {
    queryAuditLog.mockResolvedValue([]);
    const html = await renderPage();
    expect(html).toMatch(/no admin actions|nothing/i);
  });

  it('passes action and target filters to the audit query', async () => {
    queryAuditLog.mockResolvedValue([]);

    await renderPage({ action: 'credits.adjust', targetId: 'user-123' });

    expect(queryAuditLog).toHaveBeenCalledWith({
      limit: 100,
      action: 'credits.adjust',
      targetId: 'user-123',
    });
  });
});

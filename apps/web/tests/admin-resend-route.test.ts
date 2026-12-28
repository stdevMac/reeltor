import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/env', () => ({ env: { ADMIN_EMAILS: 'op@example.com', APP_URL: 'https://app.test' } }));
vi.mock('@/lib/ensure-user', () => ({ ensureUser: vi.fn() }));
vi.mock('@reeltor/db', () => ({
  db: {
    select: vi.fn(() => ({ from: vi.fn(() => ({ where: vi.fn() })) })),
    delete: vi.fn(() => ({ where: vi.fn(() => ({ returning: vi.fn(async () => []) })) })),
  },
  users: {},
  recordAdminAction: vi.fn(async () => {}),
}));
// notify* return a NotifyResult { sent, skipped? } and THROW on a Resend API
// error (M18). Default mocks report a real send so the happy-path tests pass.
vi.mock('@reeltor/storage-notify/notify', () => ({
  notifyWelcome: vi.fn(async () => ({ sent: true })),
  notifyConnectWhatsapp: vi.fn(async () => ({ sent: true })),
  notifyCreateFirstVideo: vi.fn(async () => ({ sent: true })),
}));

import { POST } from '@/app/api/admin/users/[id]/resend/route';
import { ensureUser } from '@/lib/ensure-user';
import {
  notifyConnectWhatsapp,
  notifyWelcome,
} from '@reeltor/storage-notify/notify';
import { db, recordAdminAction } from '@reeltor/db';

function req(body: unknown): Request {
  return new Request('http://localhost/api/admin/users/u9/resend', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}
const ctx = { params: Promise.resolve({ id: '00000000-0000-4000-8000-000000000009' }) };

describe('POST /api/admin/users/[id]/resend', () => {
  const selectWhere = vi.fn(async () => [] as { id: string; email: string; locale: string; marketingOptOutAt: Date | null }[]);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(db.select).mockReturnValue({
      from: vi.fn(() => ({ where: selectWhere })),
    } as unknown as ReturnType<typeof db.select>);
    selectWhere.mockResolvedValue([
      { id: '00000000-0000-4000-8000-000000000009', email: 'buyer@test.local', locale: 'en', marketingOptOutAt: null },
    ]);
  });

  it('404s for a non-admin', async () => {
    vi.mocked(ensureUser).mockResolvedValue({ id: 'x', email: 'no@example.com' } as never);
    const res = await POST(req({ kind: 'welcome' }), ctx);
    expect(res.status).toBe(404);
  });

  it('sends a promotional nudge', async () => {
    vi.mocked(ensureUser).mockResolvedValue({ id: 'op1', email: 'op@example.com', emailVerified: new Date('2026-01-01') } as never);
    const res = await POST(req({ kind: 'connect_whatsapp' }), ctx);
    expect(res.status).toBe(200);
    expect(notifyConnectWhatsapp).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'buyer@test.local', userId: '00000000-0000-4000-8000-000000000009' }),
    );
    // Audit success entry recorded only because the send actually went out.
    expect(recordAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'email.resend' }),
    );
  });

  // E-c (M19): notify* can no-op (return { sent: false }) when Resend isn't
  // configured or a promotional send is suppressed by the CAN-SPAM postal
  // gate. The route must NOT report a false success or log an audit entry —
  // surface a 502 with a reason and skip the audit record.
  it('returns 502 (and logs no audit entry) when the notify no-ops', async () => {
    vi.mocked(ensureUser).mockResolvedValue({ id: 'op1', email: 'op@example.com', emailVerified: new Date('2026-01-01') } as never);
    vi.mocked(notifyConnectWhatsapp).mockResolvedValueOnce({
      sent: false,
      skipped: 'no_postal_address',
    } as never);
    const res = await POST(req({ kind: 'connect_whatsapp' }), ctx);
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.error).toBe('not_sent');
    expect(body.reason).toBe('no_postal_address');
    expect(recordAdminAction).not.toHaveBeenCalled();
  });

  it('rejects the retired sandbox nudge manual action', async () => {
    vi.mocked(ensureUser).mockResolvedValue({ id: 'op1', email: 'op@example.com', emailVerified: new Date('2026-01-01') } as never);
    const res = await POST(req({ kind: 'sandbox_nudge' }), ctx);
    expect(res.status).toBe(400);
    expect(notifyConnectWhatsapp).not.toHaveBeenCalled();
    expect(recordAdminAction).not.toHaveBeenCalled();
  });

  it('returns 502 (and logs no audit entry) when the notify THROWS', async () => {
    vi.mocked(ensureUser).mockResolvedValue({ id: 'op1', email: 'op@example.com', emailVerified: new Date('2026-01-01') } as never);
    vi.mocked(notifyConnectWhatsapp).mockRejectedValueOnce(
      new Error('Resend send failed: rate_limit_exceeded'),
    );
    const res = await POST(req({ kind: 'connect_whatsapp' }), ctx);
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.error).toBe('send_failed');
    expect(recordAdminAction).not.toHaveBeenCalled();
  });

  it('blocks a promotional nudge for an opted-out user', async () => {
    vi.mocked(ensureUser).mockResolvedValue({ id: 'op1', email: 'op@example.com', emailVerified: new Date('2026-01-01') } as never);
    selectWhere.mockResolvedValue([{ id: '00000000-0000-4000-8000-000000000009', email: 'buyer@test.local', locale: 'en', marketingOptOutAt: new Date() }]);
    const res = await POST(req({ kind: 'connect_whatsapp' }), ctx);
    expect(res.status).toBe(409);
    expect(notifyConnectWhatsapp).not.toHaveBeenCalled();
  });

  it('allows transactional welcome even when opted out', async () => {
    vi.mocked(ensureUser).mockResolvedValue({ id: 'op1', email: 'op@example.com', emailVerified: new Date('2026-01-01') } as never);
    selectWhere.mockResolvedValue([{ id: '00000000-0000-4000-8000-000000000009', email: 'buyer@test.local', locale: 'en', marketingOptOutAt: new Date() }]);
    const res = await POST(req({ kind: 'welcome' }), ctx);
    expect(res.status).toBe(200);
    expect(notifyWelcome).toHaveBeenCalled();
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/env', () => ({ env: { ADMIN_EMAILS: 'op@example.com' } }));
vi.mock('@/lib/ensure-user', () => ({ ensureUser: vi.fn() }));
vi.mock('@/lib/account-deletion', () => ({ deleteAccount: vi.fn(async () => ({ ok: true })) }));

vi.mock('@reeltor/db', () => ({
  db: {
    select: vi.fn(() => ({ from: vi.fn(() => ({ where: vi.fn() })) })),
    delete: vi.fn(() => ({ where: vi.fn(() => ({ returning: vi.fn(async () => []) })) })),
  },
  users: {},
  recordAdminAction: vi.fn(async () => {}),
}));

import { DELETE } from '@/app/api/admin/users/[id]/route';
import { ensureUser } from '@/lib/ensure-user';
import { deleteAccount } from '@/lib/account-deletion';
import { db } from '@reeltor/db';

function req(body: unknown): Request {
  return new Request('http://localhost/api/admin/users/u9', {
    method: 'DELETE',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}
const ctx = { params: Promise.resolve({ id: '00000000-0000-4000-8000-000000000009' }) };

describe('DELETE /api/admin/users/[id]', () => {
  const selectWhere = vi.fn(async () => [{ email: 'target@test.local' }]);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(db.select).mockReturnValue({
      from: vi.fn(() => ({ where: selectWhere })),
    } as unknown as ReturnType<typeof db.select>);
    selectWhere.mockResolvedValue([{ email: 'target@test.local' }]);
    vi.mocked(deleteAccount).mockResolvedValue({ ok: true } as never);
  });

  it('404s for a non-admin', async () => {
    vi.mocked(ensureUser).mockResolvedValue({ id: 'x', email: 'no@example.com' } as never);
    const res = await DELETE(req({ confirm: 'DELETE target@test.local' }), ctx);
    expect(res.status).toBe(404);
    expect(deleteAccount).not.toHaveBeenCalled();
  });

  it('404s for an ADMIN_EMAILS address that was never verified', async () => {
    vi.mocked(ensureUser).mockResolvedValue({ id: 'op1', email: 'op@example.com', emailVerified: null } as never);
    const res = await DELETE(req({ confirm: 'DELETE target@test.local' }), ctx);
    expect(res.status).toBe(404);
    expect(deleteAccount).not.toHaveBeenCalled();
  });

  it('400s on a wrong confirmation string', async () => {
    vi.mocked(ensureUser).mockResolvedValue({ id: 'op1', email: 'op@example.com', emailVerified: new Date('2026-01-01') } as never);
    const res = await DELETE(req({ confirm: 'DELETE wrong@x.com' }), ctx);
    expect(res.status).toBe(400);
    expect(deleteAccount).not.toHaveBeenCalled();
  });

  it('deletes on a correct confirmation and audits', async () => {
    vi.mocked(ensureUser).mockResolvedValue({ id: 'op1', email: 'op@example.com', emailVerified: new Date('2026-01-01') } as never);
    const res = await DELETE(req({ confirm: 'DELETE target@test.local' }), ctx);
    expect(res.status).toBe(200);
    expect(deleteAccount).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000009');
  });

  it('409s when deleteAccount reports an active subscription', async () => {
    vi.mocked(ensureUser).mockResolvedValue({ id: 'op1', email: 'op@example.com', emailVerified: new Date('2026-01-01') } as never);
    vi.mocked(deleteAccount).mockResolvedValue({ ok: false, reason: 'active_subscription' } as never);
    const res = await DELETE(req({ confirm: 'DELETE target@test.local' }), ctx);
    expect(res.status).toBe(409);
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/env', () => ({ env: { ADMIN_EMAILS: 'op@example.com' } }));
vi.mock('@/lib/ensure-user', () => ({ ensureUser: vi.fn() }));

import { adminGuard, isAdmin } from '@/lib/admin';
import { ensureUser } from '@/lib/ensure-user';

describe('adminGuard & isAdmin', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns the actor for a verified allowlisted email', async () => {
    vi.mocked(ensureUser).mockResolvedValue({
      id: 'u1',
      email: 'op@example.com',
      role: 'member',
      emailVerified: new Date(),
    } as never);
    const res = await adminGuard();
    expect(res).toEqual({ actor: { id: 'u1', email: 'op@example.com' } });
  });

  it('rejects an unverified user even if their email is in ADMIN_EMAILS', async () => {
    vi.mocked(ensureUser).mockResolvedValue({
      id: 'u1-unverified',
      email: 'op@example.com',
      role: 'member',
      emailVerified: null,
    } as never);
    expect(
      isAdmin({ role: 'member', email: 'op@example.com', emailVerified: null }),
    ).toBe(false);
    const res = await adminGuard();
    expect('response' in res && res.response.status).toBe(404);
  });

  it('returns the actor for a user with role === "admin" even if not in ADMIN_EMAILS', async () => {
    vi.mocked(ensureUser).mockResolvedValue({
      id: 'u-admin',
      email: 'selfhost-admin@agency.local',
      role: 'admin',
    } as never);
    expect(isAdmin({ role: 'admin', email: 'selfhost-admin@agency.local' })).toBe(true);
    const res = await adminGuard();
    expect(res).toEqual({
      actor: { id: 'u-admin', email: 'selfhost-admin@agency.local' },
    });
  });

  it('returns a 404 response for a non-admin', async () => {
    vi.mocked(ensureUser).mockResolvedValue({
      id: 'u2',
      email: 'nope@example.com',
      role: 'member',
    } as never);
    const res = await adminGuard();
    expect('response' in res && res.response.status).toBe(404);
  });
});

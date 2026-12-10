import { describe, expect, it, vi } from 'vitest';
import { OrgError, InvitationError } from '@reeltor/db';

// @/lib/api → @/lib/org-context → @/lib/ensure-user transitively pulls next-auth
// which fails to resolve under vitest. Mock ensure-user so handleApiError's
// `err instanceof UnauthenticatedError` binds to the SAME stubbed class this
// test throws. (Same pattern as api/viewings/[id]/route.test.ts.)
vi.mock('@/lib/ensure-user', () => {
  class UnauthenticatedError extends Error {
    constructor() {
      super('unauthenticated');
      this.name = 'UnauthenticatedError';
    }
  }
  return {
    ensureUser: vi.fn(),
    ensureUserCached: vi.fn(),
    UnauthenticatedError,
  };
});

const { handleApiError } = await import('@/lib/api');
const { ForbiddenError } = await import('@/lib/org-context');
const { UnauthenticatedError } = await import('@/lib/ensure-user');

describe('handleApiError — team error mapping', () => {
  it('maps ForbiddenError to 403 { error: forbidden }', async () => {
    const res = handleApiError(new ForbiddenError('manager role required'));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden' });
  });

  it('maps OrgError to 409 with its code in the body', async () => {
    const res = handleApiError(
      new OrgError('user already owns an organization', 'already_owns_org'),
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'already_owns_org' });
  });

  it('maps InvitationError to 409 with its typed code (never the raw message)', async () => {
    const res = handleApiError(
      new InvitationError(
        'invitation email mismatch',
        'invitation_email_mismatch',
      ),
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'invitation_email_mismatch' });
  });

  it('still maps UnauthenticatedError to 401 (regression guard)', async () => {
    const res = handleApiError(new UnauthenticatedError());
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthenticated' });
  });

  it('falls through to 500 internal_error without leaking the raw message', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const sensitive = new Error(
        'relation "secret_table" does not exist; password=super-secret-token',
      );
      const res = handleApiError(sensitive);
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body).toEqual({ error: 'internal_error' });
      expect(JSON.stringify(body)).not.toContain('super-secret-token');
      expect(JSON.stringify(body)).not.toContain('secret_table');
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

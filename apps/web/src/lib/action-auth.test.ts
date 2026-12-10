import { beforeEach, describe, expect, it, vi } from 'vitest';

const ensureUserMock = vi.hoisted(() => vi.fn());
const UnauthenticatedError = vi.hoisted(
  () =>
    class UnauthenticatedError extends Error {
      constructor() {
        super('unauthenticated');
        this.name = 'UnauthenticatedError';
      }
    },
);

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: ensureUserMock,
  UnauthenticatedError,
}));

// Mirrors next/navigation: redirect() reports by THROWING, so a caller can
// never fall through it. A stub that returned normally would let a broken
// helper hand the action a null user and still pass.
const redirectMock = vi.hoisted(() =>
  vi.fn((url: string) => {
    const err = new Error(`NEXT_REDIRECT;${url}`);
    (err as { digest?: string }).digest = `NEXT_REDIRECT;push;${url};307;`;
    throw err;
  }),
);
vi.mock('next/navigation', () => ({ redirect: redirectMock }));

import { ensureUserOrRedirect, resolveActorOrFail } from './action-auth';

beforeEach(() => {
  ensureUserMock.mockReset();
  redirectMock.mockClear();
});

describe('resolveActorOrFail', () => {
  it('returns the resolved user when the session is live', async () => {
    ensureUserMock.mockResolvedValue({ id: 'u1', email: 'a@test.local' });
    await expect(resolveActorOrFail()).resolves.toEqual({
      ok: true,
      user: { id: 'u1', email: 'a@test.local' },
    });
  });

  it('maps a stale/orphaned session to a typed unauthorized failure', async () => {
    ensureUserMock.mockRejectedValue(new UnauthenticatedError());
    await expect(resolveActorOrFail()).resolves.toEqual({
      ok: false,
      error: 'unauthorized',
    });
  });

  it('re-throws anything that is not an authentication failure', async () => {
    // Swallowing these would hide real outages (Postgres down) behind a
    // "please sign in again" message AND drop the Sentry report.
    const boom = new Error('connection terminated unexpectedly');
    ensureUserMock.mockRejectedValue(boom);
    await expect(resolveActorOrFail()).rejects.toBe(boom);
  });
});

describe('ensureUserOrRedirect', () => {
  // The listing mutations return Promise<void> and report every other failure
  // by navigating, so they have no result union to carry a code in. Before
  // this, a stale cookie made them throw and the customer got an unhandled
  // error digest instead of the sign-in screen middleware would have given a
  // plain page request for the very same cookie.
  it('returns the user when the session is live', async () => {
    ensureUserMock.mockResolvedValue({ id: 'u1' });
    await expect(ensureUserOrRedirect('es-AR')).resolves.toEqual({ id: 'u1' });
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it('bounces a stale session to the locale-correct sign-in page', async () => {
    ensureUserMock.mockRejectedValue(new UnauthenticatedError());
    await expect(ensureUserOrRedirect('pt-BR')).rejects.toThrow(/NEXT_REDIRECT/);
    expect(redirectMock).toHaveBeenCalledWith('/pt-BR/sign-in');
  });

  it('re-throws a real outage instead of disguising it as a sign-out', async () => {
    const boom = new Error('connection terminated unexpectedly');
    ensureUserMock.mockRejectedValue(boom);
    await expect(ensureUserOrRedirect('en')).rejects.toBe(boom);
    expect(redirectMock).not.toHaveBeenCalled();
  });
});

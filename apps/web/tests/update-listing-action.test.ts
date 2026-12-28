/**
 * Guard test for updateListingAction (MEDIUM #11).
 *
 * Malformed input must NOT surface as an unhandled 500: amenities are parsed
 * defensively (no raw JSON.parse SyntaxError) and a Zod validation failure is
 * caught and returned to the form instead of thrown.
 *
 * redirect()/revalidatePath() are mocked so the server action's control-flow
 * throw is capturable; ensure-user is stubbed. The parse fails before any DB
 * call, so no seeding is needed.
 */
import { describe, it, expect, vi } from 'vitest';

class RedirectError extends Error {
  constructor(public url: string) {
    super('NEXT_REDIRECT');
  }
}

vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new RedirectError(url);
  },
}));

vi.mock('next/cache', () => ({
  revalidatePath: () => {},
}));

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => ({ id: '00000000-0000-0000-0000-000000000001' }),
}));

vi.mock('@/lib/org-context', () => ({
  assertNotViewer: vi.fn(async () => ({
    user: { id: '00000000-0000-0000-0000-000000000001' },
    org: null,
  })),
  ViewerReadOnlyError: class ViewerReadOnlyError extends Error {},
}));

vi.mock('@/lib/team-access', () => ({
  getAppAccess: async () => ({ hasAccess: true }),
}));

import { updateListingAction } from '../src/app/[locale]/app/listings/_actions';

const LISTING_ID = '11111111-1111-1111-1111-111111111111';

describe('updateListingAction input guard', () => {
  it('answers the form (no 500) on malformed amenities + invalid field', async () => {
    const fd = new FormData();
    fd.set('status', 'bogus'); // not in STATUSES → ZodError
    fd.set('addressFull', 'Calle Falsa 123');
    fd.set('amenities', 'not-json'); // raw JSON.parse would throw SyntaxError (500)

    expect(await updateListingAction('en', LISTING_ID, fd)).toMatchObject({
      errorField: 'status',
    });
  });
});

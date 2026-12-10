/**
 * Regression: every marketing server action must answer a stale session with
 * the typed `unauthorized` code instead of letting ensureUser()'s
 * UnauthenticatedError escape the action's ActionResult union.
 *
 * The Studio surfaces `errors.<code>` for whatever comes back; an escaping
 * throw instead renders a Next error digest with no message and no retry path.
 */
import { describe, expect, it, vi } from 'vitest';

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
  UnauthenticatedError,
  ensureUser: vi.fn(async () => {
    throw new UnauthenticatedError();
  }),
}));

// Nothing past the auth seam may run.
const unreachable = vi.hoisted(
  () => (name: string) => () => {
    throw new Error(`${name} must not run for an unauthenticated request`);
  },
);
vi.mock('@/lib/org-context', () => ({
  assertNotViewer: unreachable('assertNotViewer'),
  ViewerReadOnlyError: class ViewerReadOnlyError extends Error {},
}));
vi.mock('@/lib/team-access', () => ({
  getAppAccess: unreachable('getAppAccess'),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

import {
  archiveMarketingPostAction,
  dismissMarketingOpportunityAction,
  duplicateMarketingPostAction,
  generateMarketingPostAction,
  markMarketingPostPublishedAction,
  quickPostAction,
  recordMarketingPostEventAction,
  regenerateMarketingCaptionAction,
  scheduleMarketingPostAction,
  unscheduleMarketingPostAction,
  updateMarketingPostCaptionAction,
} from './_actions';

const POST_ID = '11111111-1111-4111-8111-111111111111';
const LISTING_ID = '22222222-2222-4222-8222-222222222222';
const REQUEST_ID = 'req-unauthorized-regression';

const CASES: Array<[string, () => Promise<{ ok: boolean; error?: string }>]> = [
  [
    'generateMarketingPostAction',
    () =>
      generateMarketingPostAction({
        requestId: REQUEST_ID,
        listingId: LISTING_ID,
        template: 'just_listed',
        aspects: ['1x1'],
      }),
  ],
  [
    'updateMarketingPostCaptionAction',
    () =>
      updateMarketingPostCaptionAction({
        postId: POST_ID,
        caption: 'Updated caption',
        hashtags: ['#listing'],
      }),
  ],
  [
    'scheduleMarketingPostAction',
    () =>
      scheduleMarketingPostAction({
        postId: POST_ID,
        scheduledAt: new Date(Date.now() + 86_400_000).toISOString(),
      }),
  ],
  [
    'unscheduleMarketingPostAction',
    () => unscheduleMarketingPostAction({ postId: POST_ID }),
  ],
  [
    'markMarketingPostPublishedAction',
    () => markMarketingPostPublishedAction({ postId: POST_ID }),
  ],
  [
    'archiveMarketingPostAction',
    () => archiveMarketingPostAction({ postId: POST_ID }),
  ],
  [
    'regenerateMarketingCaptionAction',
    () => regenerateMarketingCaptionAction({ postId: POST_ID }),
  ],
  [
    'recordMarketingPostEventAction',
    () =>
      recordMarketingPostEventAction({
        postId: POST_ID,
        event: 'caption_copied',
      }),
  ],
  [
    'dismissMarketingOpportunityAction',
    () =>
      dismissMarketingOpportunityAction({
        listingId: LISTING_ID,
        opportunityType: 'launch_listing',
      }),
  ],
  [
    'duplicateMarketingPostAction',
    () =>
      duplicateMarketingPostAction({ postId: POST_ID, requestId: REQUEST_ID }),
  ],
  [
    'quickPostAction',
    () =>
      quickPostAction({
        requestId: REQUEST_ID,
        listingId: LISTING_ID,
        template: 'just_listed',
      }),
  ],
];

describe('marketing actions answer a stale session with a typed result', () => {
  it.each(CASES)('%s', async (_name, run) => {
    await expect(run()).resolves.toEqual({ ok: false, error: 'unauthorized' });
  });
});

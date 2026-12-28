import {
  claimDueMarketingReminderPosts,
  markMarketingReminderSent,
  releaseMarketingReminderClaim,
  type ClaimedMarketingReminderPost,
  liveAppUrl,
} from '@reeltor/db';
import {
  appLink,
  notifyMarketingPostReminder,
  type MarketingReminderLocale,
  type NotifyResult,
} from '@reeltor/storage-notify/notify';

function normalizeLocale(locale: string | null): MarketingReminderLocale {
  return locale === 'es-AR' || locale === 'pt-BR' ? locale : 'en';
}

function postLabelForReminder(post: ClaimedMarketingReminderPost): string {
  const caption = post.caption?.trim();
  if (caption) return caption.slice(0, 80);
  return post.template.replace(/_/g, ' ');
}

export interface MarketingReminderSweepDeps {
  now(): Date;
  appUrl: string;
  claimDuePosts(args: { now: Date }): Promise<ClaimedMarketingReminderPost[]>;
  markReminderSent(args: {
    postId: string;
    sentAt: Date;
    claimToken: string;
  }): Promise<void>;
  releaseReminderClaim(args: {
    postId: string;
    claimToken: string;
  }): Promise<void>;
  sendReminder(args: {
    postId: string;
    to: string;
    locale: MarketingReminderLocale;
    postLabel: string;
    marketingHref: string;
  }): Promise<NotifyResult>;
}

export async function runMarketingReminderSweep(
  deps: MarketingReminderSweepDeps,
): Promise<number> {
  const now = deps.now();
  const due = await deps.claimDuePosts({ now });
  let processed = 0;
  let firstError: unknown;
  for (const post of due) {
    const locale = normalizeLocale(post.userLocale);
    const marketingHref = appLink(
      deps.appUrl,
      locale,
      `/app/marketing?post=${post.id}`,
    );
    try {
      await deps.sendReminder({
        postId: post.id,
        to: post.userEmail,
        locale,
        postLabel: postLabelForReminder(post),
        marketingHref,
      });
      await deps.markReminderSent({
        postId: post.id,
        sentAt: deps.now(),
        claimToken: post.reminderClaimToken,
      });
      processed += 1;
    } catch (err) {
      // Keep going: the rest of the batch is already claimed, so bailing out
      // here would leave those reminders unsent until their claims expire.
      firstError ??= err;
      try {
        await deps.releaseReminderClaim({
          postId: post.id,
          claimToken: post.reminderClaimToken,
        });
      } catch (releaseErr) {
        console.error(
          '[marketing-reminder-sweep] claim release failed for',
          post.id,
          releaseErr instanceof Error ? releaseErr.message : releaseErr,
        );
      }
    }
  }
  if (firstError !== undefined) throw firstError;
  return processed;
}

export const defaultMarketingReminderSweepDeps: MarketingReminderSweepDeps = {
  now: () => new Date(),
  get appUrl() {
    return liveAppUrl();
  },
  claimDuePosts: claimDueMarketingReminderPosts,
  markReminderSent: (args) =>
    markMarketingReminderSent(args.postId, args.sentAt, args.claimToken),
  releaseReminderClaim: (args) =>
    releaseMarketingReminderClaim(args.postId, args.claimToken),
  async sendReminder(args) {
    return notifyMarketingPostReminder({
      to: args.to,
      locale: args.locale,
      postLabel: args.postLabel,
      marketingHref: args.marketingHref,
    });
  },
};

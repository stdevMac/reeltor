import { withViewingReminderAuthority } from '@reeltor/db';
import type { ViewingNotification } from '@reeltor/scheduling';
import {
  handleViewingNotification,
  type ViewingSenders,
} from './viewing-notify-subscriber';

/**
 * Buyer reminders are stale once the viewing changes. A dedicated database
 * session holds the viewing row authority through the provider boundary, so a
 * concurrent cancellation either wins first or waits without pinning the
 * primary pool needed by the nested send/settlement transactions.
 */
export async function deliverWithViewingAuthority(
  notification: ViewingNotification,
  deliver: () => Promise<void>,
): Promise<boolean> {
  if (notification.kind !== 'buyer_reminder') {
    await deliver();
    return true;
  }
  const result = await withViewingReminderAuthority({
    viewingId: notification.viewingId,
    userId: notification.userId,
    startAt: new Date(notification.startAtIso),
  }, deliver);
  return result.authorized;
}

/**
 * Legacy Redis backlog compatibility. A stale reminder is a terminal consume
 * (trim it without sending); transport absence is retryable (preserve it).
 */
export async function dispatchBackloggedViewingNotification(
  userId: string,
  notification: ViewingNotification,
  deps: {
    getSenders: (userId: string) => ViewingSenders | undefined;
    hasLiveTransport: (userId: string) => boolean;
    deliver?: (
      notification: ViewingNotification,
      senders: ViewingSenders,
    ) => Promise<void>;
  },
): Promise<boolean> {
  const senders = deps.getSenders(userId);
  if (!senders || !deps.hasLiveTransport(userId)) return false;
  await deliverWithViewingAuthority(notification, () =>
    (deps.deliver ?? handleViewingNotification)(notification, senders),
  );
  return true;
}

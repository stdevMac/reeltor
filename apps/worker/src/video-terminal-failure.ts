/**
 * Terminal-failure handling for process-video jobs.
 *
 * Called from worker.on('failed') once BullMQ has exhausted attempts OR the
 * error is UnrecoverableError (stalls, non-retryable). Marks queued|processing
 * videos as failed and notifies the owner by email.
 */
import { and, eq, inArray, isNull } from 'drizzle-orm';
import {
  db,
  lockWorkspaceTransition,
  returnMemberUsage,
  users,
  videos,
} from '@reeltor/db';

export type VideoTerminalFailureDeps = {
  notifyVideoFailed: (opts: {
    to: string;
    address: string;
    videoId: string;
    reason: string;
    locale?: string | null;
  }) => Promise<unknown>;
  /** Test barrier after observing identity and immediately before the CAS. */
  beforeClaim?: () => Promise<void>;
};

export type VideoTerminalFailureInput = {
  videoId: string;
  attemptToken: string;
  error: Error;
};

const defaultDeps: VideoTerminalFailureDeps = {
  notifyVideoFailed: async (opts) => {
    const { notifyVideoFailed } = await import('@reeltor/storage-notify/notify');
    return notifyVideoFailed(opts);
  },
};

export async function handleVideoTerminalFailure(
  input: VideoTerminalFailureInput,
  deps: Partial<VideoTerminalFailureDeps> = {},
): Promise<void> {
  const { videoId, attemptToken, error: err } = input;
  const { notifyVideoFailed } = { ...defaultDeps, ...deps };

  let v:
    | {
        userId: string;
        orgId: string | null;
        listingMeta: unknown;
      }
    | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    const outcome = await db.transaction(async (tx) => {
      const [observed] = await tx
        .select({
          userId: videos.userId,
          orgId: videos.orgId,
          attemptToken: videos.attemptToken,
        })
        .from(videos)
        .where(eq(videos.id, videoId))
        .limit(1);
      if (!observed) return { state: 'done' as const, value: undefined };
      if (observed.attemptToken !== attemptToken) {
        return { state: 'done' as const, value: undefined };
      }

      await lockWorkspaceTransition(tx, observed.userId);
      await deps.beforeClaim?.();
      const [claimed] = await tx
        .update(videos)
        .set({ status: 'failed', error: err.message, completedAt: new Date() })
        .where(
          and(
            eq(videos.id, videoId),
            eq(videos.attemptToken, attemptToken),
            eq(videos.userId, observed.userId),
            observed.orgId === null
              ? isNull(videos.orgId)
              : eq(videos.orgId, observed.orgId),
            inArray(videos.status, ['queued', 'processing']),
          ),
        )
        .returning({
          userId: videos.userId,
          orgId: videos.orgId,
          listingMeta: videos.listingMeta,
          createdAt: videos.createdAt,
        });
      if (!claimed) {
        const [stillTerminal] = await tx
          .select({
            status: videos.status,
            attemptToken: videos.attemptToken,
          })
          .from(videos)
          .where(eq(videos.id, videoId))
          .limit(1);
        if (
          !stillTerminal ||
          stillTerminal.attemptToken !== attemptToken ||
          (stillTerminal.status !== 'queued' &&
            stillTerminal.status !== 'processing')
        ) {
          return { state: 'done' as const, value: undefined };
        }
        return { state: 'retry' as const };
      }

      // The page says a failed video costs nothing of the monthly cap.
      await returnMemberUsage(
        { userId: claimed.userId, orgId: claimed.orgId, kind: 'video' },
        claimed.createdAt,
        tx,
      );
      return { state: 'done' as const, value: claimed };
    });
    if (outcome.state === 'retry') continue;
    v = outcome.value;
    break;
  }
  if (!v) return;

  try {
    const [owner] = await db
      .select({ email: users.email, locale: users.locale })
      .from(users)
      .where(eq(users.id, v.userId))
      .limit(1);
    if (owner?.email) {
      const meta = (v.listingMeta ?? {}) as Record<string, unknown>;
      const address =
        typeof meta.address === 'string' && meta.address
          ? meta.address
          : owner.locale === 'es-AR'
            ? 'tu propiedad'
            : owner.locale === 'pt-BR'
              ? 'seu imóvel'
              : 'your listing';
      await notifyVideoFailed({
        to: owner.email,
        address,
        videoId,
        reason: err.message,
        locale: owner.locale,
      });
    }
  } catch (mailErr) {
    console.error('[worker] notifyVideoFailed failed', mailErr);
  }
}

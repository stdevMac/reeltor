import { randomUUID } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db, enqueueCleanupJobs, videos } from '@reeltor/db';
import { deleteObject as r2DeleteObject, putFile as r2PutFile } from '@reeltor/storage-notify/r2';

export interface StreamableUpload {
  shortcode: string;
  url: string;
}

export interface VideoOutputFiles {
  master16x9Path: string;
  portrait9x16Path: string;
  square1x1Path: string;
  /** Optional: absent on legacy callers and on a failed derivative. */
  whatsappPath?: string;
  whatsappBytes?: number;
  whatsappSeconds?: number;
  master16x9UnbrandedPath?: string;
}

export interface PersistVideoOutputDeps {
  putFile?: (key: string, path: string, contentType: string) => Promise<void>;
  deleteObject?: (key: string) => Promise<void>;
  deleteStreamable?: (shortcode: string) => Promise<void>;
  enqueueCleanup?: (
    userIdSnapshot: string,
    cleanup: { r2Keys: string[]; streamableShortcodes: string[] },
  ) => Promise<void>;
  afterExternalWrites?: () => Promise<void>;
  onAssigneeObserved?: (userId: string) => Promise<void>;
  onFenceAcquired?: (userId: string) => Promise<void>;
}

export interface PersistedVideoOutputs {
  masterKey: string;
  portraitKey: string;
  key9x16: string;
  key1x1: string;
  streamableUrl: string | null;
  whatsappKey: string | null;
  unbrandedKey: string | null;
}

/**
 * Write final R2 objects and persist every key under the current assignee's
 * account-deletion fence. Provider/render work is deliberately completed
 * before this short critical section. Any uploaded-but-uncommitted object is
 * compensating-deleted after persistence failure; cleanup failures are
 * durably queued for retry.
 */
export async function persistVideoOutputs(input: {
  videoId: string;
  expectedAttemptToken?: string;
  expectedOrgId: string | null;
  cleanupUserIdSnapshot: string;
  files: VideoOutputFiles;
  streamable: StreamableUpload | null;
  deps?: PersistVideoOutputDeps;
}): Promise<PersistedVideoOutputs> {
  const putFile = input.deps?.putFile ?? r2PutFile;
  const deleteObject = input.deps?.deleteObject ?? r2DeleteObject;
  const deleteStreamable =
    input.deps?.deleteStreamable ?? (async () => {});
  const enqueueCleanup = input.deps?.enqueueCleanup ?? enqueueOutputCleanup;
  const orgIdentity =
    input.expectedOrgId === null
      ? isNull(videos.orgId)
      : eq(videos.orgId, input.expectedOrgId);
  const attemptIdentity = input.expectedAttemptToken
    ? eq(videos.attemptToken, input.expectedAttemptToken)
    : undefined;
  // A failed attempt may leave durable cleanup behind. Keep every output from
  // this attempt under a fresh generation so that cleanup can never delete a
  // later retry's live files for the same logical video.
  const generation = randomUUID();
  const keys: PersistedVideoOutputs = {
    masterKey: `videos/${input.videoId}/${generation}/master.mp4`,
    portraitKey: `videos/${input.videoId}/${generation}/portrait.mp4`,
    key9x16: `videos/${input.videoId}/${generation}/9x16.mp4`,
    key1x1: `videos/${input.videoId}/${generation}/1x1.mp4`,
    streamableUrl: input.streamable?.url ?? null,
    whatsappKey: input.files.whatsappPath
      ? `videos/${input.videoId}/${generation}/whatsapp.mp4`
      : null,
    unbrandedKey: input.files.master16x9UnbrandedPath
      ? `videos/${input.videoId}/${generation}/unbranded_16x9.mp4`
      : null,
  };
  const uploaded = new Set<string>();
  let cleanupUserId = input.cleanupUserIdSnapshot;
  let streamableNeedsCleanup = input.streamable !== null;

  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const [assignee] = await db
        .select({ userId: videos.userId })
        .from(videos)
        .where(and(eq(videos.id, input.videoId), orgIdentity, attemptIdentity))
        .limit(1);
      if (!assignee) throw new Error('video removed before output upload');
      cleanupUserId = assignee.userId;
      await input.deps?.onAssigneeObserved?.(assignee.userId);

      const persisted = await db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`account-delete:${assignee.userId}`}, 0))`,
        );
        await input.deps?.onFenceAcquired?.(assignee.userId);
        const [current] = await tx
          .select({ id: videos.id })
          .from(videos)
          .where(
            and(
              eq(videos.id, input.videoId),
              eq(videos.userId, assignee.userId),
              orgIdentity,
              attemptIdentity,
              eq(videos.status, 'processing'),
            ),
          )
          .for('update')
          .limit(1);
        if (!current) return false;

        uploaded.add(keys.masterKey);
        await putFile(keys.masterKey, input.files.master16x9Path, 'video/mp4');
        uploaded.add(keys.portraitKey);
        await putFile(
          keys.portraitKey,
          input.files.portrait9x16Path,
          'video/mp4',
        );
        uploaded.add(keys.key9x16);
        await putFile(keys.key9x16, input.files.portrait9x16Path, 'video/mp4');
        uploaded.add(keys.key1x1);
        await putFile(keys.key1x1, input.files.square1x1Path, 'video/mp4');
        if (keys.whatsappKey && input.files.whatsappPath) {
          uploaded.add(keys.whatsappKey);
          await putFile(keys.whatsappKey, input.files.whatsappPath, 'video/mp4');
        }
        if (keys.unbrandedKey && input.files.master16x9UnbrandedPath) {
          uploaded.add(keys.unbrandedKey);
          await putFile(
            keys.unbrandedKey,
            input.files.master16x9UnbrandedPath,
            'video/mp4',
          );
        }
        await input.deps?.afterExternalWrites?.();
        const [ready] = await tx
          .update(videos)
          .set({
            status: 'ready',
            outputStreamableUrl: input.streamable?.url ?? null,
            outputMasterR2Key: keys.masterKey,
            outputPortraitR2Key: keys.portraitKey,
            r2Key9x16: keys.key9x16,
            r2Key1x1: keys.key1x1,
            r2KeyWhatsapp: keys.whatsappKey,
            whatsappCutBytes: input.files.whatsappBytes ?? null,
            whatsappCutSeconds:
              input.files.whatsappSeconds != null
                ? Math.round(input.files.whatsappSeconds)
                : null,
            r2Key16x9Unbranded: keys.unbrandedKey,
            completedAt: new Date(),
          })
          .where(
            and(
              eq(videos.id, input.videoId),
              eq(videos.userId, assignee.userId),
              orgIdentity,
              attemptIdentity,
              eq(videos.status, 'processing'),
            ),
          )
          .returning({ id: videos.id });
        if (!ready)
          throw new Error('video removed before output key persistence');
        return true;
      });
      if (persisted) {
        uploaded.clear();
        streamableNeedsCleanup = false;
        return keys;
      }
    }
    throw new Error('video assignment changed during output upload');
  } catch (persistError) {
    const failedR2Keys: string[] = [];
    for (const key of uploaded) {
      try {
        await deleteObject(key);
      } catch {
        failedR2Keys.push(key);
      }
    }
    const failedStreamable: string[] = [];
    if (streamableNeedsCleanup && input.streamable) {
      try {
        await deleteStreamable(input.streamable.shortcode);
      } catch {
        failedStreamable.push(input.streamable.shortcode);
      }
    }
    if (failedR2Keys.length > 0 || failedStreamable.length > 0) {
      await enqueueCleanup(cleanupUserId, {
        r2Keys: failedR2Keys,
        streamableShortcodes: failedStreamable,
      });
    }
    throw persistError;
  }
}

async function enqueueOutputCleanup(
  userIdSnapshot: string,
  cleanup: { r2Keys: string[]; streamableShortcodes: string[] },
): Promise<void> {
  await db.transaction((tx) =>
    enqueueCleanupJobs(tx, [
      ...(cleanup.r2Keys.length > 0
        ? [
            {
              userIdSnapshot,
              kind: 'r2_delete' as const,
              payload: { keys: cleanup.r2Keys },
            },
          ]
        : []),
      ...cleanup.streamableShortcodes.map((shortcode) => ({
        userIdSnapshot,
        kind: 'provider_delete' as const,
        payload: { provider: 'streamable', shortcode },
      })),
    ]),
  );
}

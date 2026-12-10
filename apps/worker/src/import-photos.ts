import { createHash, randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import {
  db,
  enqueueCleanupJobs,
  listingImports,
  organizations,
  users,
  type ListingImportPayload,
} from '@reeltor/db';
import {
  deleteObject as r2DeleteObject,
  putObject as r2PutObject,
} from '@reeltor/storage-notify/r2';
import { notifyImportFailed } from '@reeltor/storage-notify/notify';
import {
  downloadImage,
  DownloadImageError,
  DOWNLOAD_MAX_BYTES,
  DOWNLOAD_TIMEOUT_MS,
} from '@reeltor/storage-notify/download-image';
import {
  PHOTO_CDN_DOMAINS,
  PHOTO_PATH_HINTS,
  fetchHostedListingImages,
  type ContextHostedImage,
} from '@reeltor/scrapers';
import { env } from './env.js';
import { safeImageFetch, SsrfError } from './safe-fetch';
import {
  durableJobScopeMatches,
  durableJobScopePredicateWithOwnerTransition,
  reconcileDurableJobScope,
} from './durable-job-scope.js';

const MAX_PHOTOS = 30;
const FETCH_TIMEOUT_MS = DOWNLOAD_TIMEOUT_MS;

const CONTENT_TYPE_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
  Accept: 'image/*',
} as const;

function hash8(input: string): string {
  return createHash('sha256').update(input).digest('hex').slice(0, 8);
}

/** Normalised (lowercased, param-stripped) content-type → file extension. */
function extFromContentType(ct: string): string {
  return CONTENT_TYPE_TO_EXT[ct] ?? 'jpg';
}

/**
 * A 200 alone is NOT proof we got a photo. Anti-bot CDNs (e.g. Argenprop's)
 * soft-block datacenter IPs by returning an empty `200 text/html`, which the
 * old code happily stored as a 0-byte "photo" — producing broken images on the
 * listing and a useless video. Only treat a response as a real image when it
 * has an `image/*` content-type AND a non-empty body.
 */
export function isUsableImageResponse(
  contentType: string,
  byteLength: number,
): boolean {
  return byteLength > 0 && contentType.startsWith('image/');
}

/** Photo-CDN domains to host-pin context.dev's manifest to, for a given source. */
function allowedDomainsForSource(
  source: string | undefined,
  sourceUrl: string,
): string[] {
  const known = (PHOTO_CDN_DOMAINS as Record<string, readonly string[]>)[
    source ?? ''
  ];
  if (known) return [...known];
  // Unknown source: pin to the listing page's own host + registrable domain.
  try {
    const host = new URL(sourceUrl).hostname.toLowerCase();
    const parts = host.split('.');
    const registrable = parts.length >= 2 ? parts.slice(-2).join('.') : host;
    return Array.from(new Set([host, registrable]));
  } catch {
    return [];
  }
}

export interface ImportPhotoDeps {
  /** SSRF-guarded image fetch. Defaults to the worker's safeImageFetch. */
  imageFetch?: (
    url: string,
    opts: { signal: AbortSignal; headers: Record<string, string> },
  ) => Promise<Response>;
  /** R2 upload. Defaults to the pipeline's putObject. */
  putObject?: (key: string, buf: Buffer, contentType: string) => Promise<void>;
  /**
   * Re-fetch a blocked listing page's photos through context.dev's proxy,
   * returning downloadable CDN copies. Defaults to a context.dev client that
   * no-ops (returns []) when CONTEXT_DEV_API_KEY is unset.
   */
  fetchHostedImages?: (
    pageUrl: string,
    allowedDomains: readonly string[],
    requireSrcIncludes: readonly string[],
  ) => Promise<ContextHostedImage[]>;
  /** Test barrier immediately before the deletion fence is acquired. */
  beforeExternalWrite?: () => Promise<void>;
  /** Test barrier after upload and before durable key persistence. */
  afterExternalWrite?: (key: string) => Promise<void>;
  /** Injectable compensating delete for uploaded-but-unpersisted objects. */
  deleteObject?: (key: string) => Promise<void>;
  /** Test-only durable-persist override. Production persists through the tx. */
  persistUploadedObject?: (input: {
    importId: string;
    userId: string;
    sourceUrl: string;
    r2Key: string;
  }) => Promise<void>;
  /** Injectable terminal notifier so failure-path tests never call Resend. */
  notifyImportFailed?: typeof notifyImportFailed;
}

async function defaultFetchHostedImages(
  pageUrl: string,
  allowedDomains: readonly string[],
  requireSrcIncludes: readonly string[],
): Promise<ContextHostedImage[]> {
  const apiKey = env.CONTEXT_DEV_API_KEY;
  if (!apiKey) {
    console.warn(
      '[import-photos] CONTEXT_DEV_API_KEY not set — skipping proxy image fallback',
    );
    return [];
  }
  return fetchHostedListingImages(pageUrl, {
    apiKey,
    allowedDomains,
    requireSrcIncludes,
  });
}

/**
 * Download a single image to R2 under stream limits (15s / 20 MiB / 3 redirects
 * / magic bytes) via `@reeltor/pipeline/download-image`. Never buffers with
 * unbounded `arrayBuffer()`. `keySeed` is hashed into the R2 key (seeded with
 * the ORIGINAL source URL so keys stay stable even when the fetched URL is an
 * ephemeral proxy/CDN copy). Returns the r2Key on success, or null when the
 * URL is blocked, errors, or isn't a real image.
 */
async function downloadImageToR2(
  fetchUrl: string,
  keySeed: string,
  index: number,
  ctx: {
    importId: string;
    upload: (
      index: number,
      keySeed: string,
      ext: string,
      buffer: Buffer,
      contentType: string,
    ) => Promise<string | null>;
  },
  imageFetch: NonNullable<ImportPhotoDeps['imageFetch']>,
): Promise<string | null> {
  try {
    // safeImageFetch already enforces SSRF + connect-time pinning + redirects;
    // downloadImage layers size/time/magic bounds and never uses arrayBuffer().
    const result = await downloadImage(fetchUrl, {
      timeoutMs: FETCH_TIMEOUT_MS,
      maxBytes: DOWNLOAD_MAX_BYTES,
      maxRedirects: 3,
      // When the worker's SSRF-guarded fetch is provided, skip the second
      // assert (safeImageFetch already revalidated every hop).
      assertSafeUrl: async () => {},
      fetchImpl: async (url, init) => {
        const headers: Record<string, string> = { ...BROWSER_HEADERS };
        const h = init?.headers;
        if (h && typeof h === 'object' && !(h instanceof Headers)) {
          for (const [k, v] of Object.entries(h as Record<string, string>)) {
            headers[k] = v;
          }
        }
        return imageFetch(String(url), {
          // downloadImage always passes a controller signal; fall back so the
          // SSRF fetch's required AbortSignal stays typed and time-bounded.
          signal: init?.signal ?? AbortSignal.timeout(FETCH_TIMEOUT_MS),
          headers,
        });
      },
    });

    if (!isUsableImageResponse(result.contentType, result.bytesRead)) {
      console.warn(
        `[import-photos] ${ctx.importId} photo ${index}: not an image (${result.contentType}, ${result.bytesRead} bytes) from ${fetchUrl}`,
      );
      return null;
    }

    const ext = extFromContentType(result.contentType);
    return ctx.upload(index, keySeed, ext, result.buffer, result.contentType);
  } catch (err) {
    if (err instanceof SsrfError) {
      console.warn(
        `[import-photos] ${ctx.importId} photo ${index}: blocked by SSRF guard — ${err.message}`,
      );
      return null;
    }
    if (err instanceof DownloadImageError) {
      console.warn(
        `[import-photos] ${ctx.importId} photo ${index}: download rejected (${err.code}) — ${err.message}`,
      );
      return null;
    }
    throw err;
  }
}

export async function processImportPhotos(
  data: {
    importId: string;
    userId: string;
    orgId: string | null;
    /** When true, re-download even if photoStatus is already 'done' (JOB-02). */
    force?: boolean;
  },
  deps: ImportPhotoDeps = {},
): Promise<void> {
  const { importId, force = false } = data;
  const imageFetch =
    deps.imageFetch ??
    (safeImageFetch as NonNullable<ImportPhotoDeps['imageFetch']>);
  const putObject = deps.putObject ?? r2PutObject;
  const deleteObject = deps.deleteObject ?? r2DeleteObject;
  const sendImportFailed = deps.notifyImportFailed ?? notifyImportFailed;
  const fetchHostedImages = deps.fetchHostedImages ?? defaultFetchHostedImages;
  // A cleanup job from a failed/ambiguous attempt must never target an object
  // later made live by retrying the same logical import.
  const uploadGeneration = randomUUID();

  const compensateCandidate = async (
    userId: string,
    r2Key: string,
  ): Promise<void> => {
    try {
      await deleteObject(r2Key);
    } catch (deleteErr) {
      console.error('[import-photos] candidate cleanup failed', {
        importId,
        r2Key,
        deleteErr,
      });
      // This must be an independent transaction: the upload/persistence
      // transaction is about to roll back, while the cleanup intent must
      // survive so the cleanup sweep can retry the idempotent R2 delete.
      await db.transaction(async (cleanupTx) => {
        await enqueueCleanupJobs(cleanupTx, [
          {
            userIdSnapshot: userId,
            kind: 'r2_delete',
            payload: { keys: [r2Key] },
          },
        ]);
      });
      console.warn('[import-photos] queued durable candidate cleanup', {
        importId,
        r2Key,
      });
    }
  };

  const [row] = await db
    .select()
    .from(listingImports)
    .where(eq(listingImports.id, importId));

  if (!row) {
    console.log(`[import-photos] import ${importId} not found, skipping`);
    return;
  }
  let teamOwnerUserId: string | null = null;
  if (!durableJobScopeMatches(row, data) && row.orgId !== null) {
    const [organization] = await db
      .select({ ownerUserId: organizations.ownerUserId })
      .from(organizations)
      .where(eq(organizations.id, row.orgId))
      .limit(1);
    teamOwnerUserId = organization?.ownerUserId ?? null;
  }
  const effectiveScope = reconcileDurableJobScope(row, data, teamOwnerUserId);
  if (!effectiveScope) {
    console.warn(
      `[import-photos] immutable scope mismatch for ${importId}, skipping`,
    );
    return;
  }
  const importFence = and(
    eq(listingImports.id, importId),
    durableJobScopePredicateWithOwnerTransition(listingImports, data),
  );
  const upload = async (
    index: number,
    keySeed: string,
    ext: string,
    buffer: Buffer,
    contentType: string,
  ): Promise<string | null> => {
    await deps.beforeExternalWrite?.();
    // Team work can be reassigned while a durable job is queued. Snapshot the
    // current assignee, lock THAT user's deletion fence before touching the
    // child row, then condition the row lock on the snapshot. If assignment
    // moved in between, retry from the user lock rather than creating the
    // child->user lock inversion that account deletion avoids globally.
    for (let attempt = 0; attempt < 3; attempt++) {
      const [assignee] = await db
        .select({ userId: listingImports.userId })
        .from(listingImports)
        .where(
          and(
            eq(listingImports.id, importId),
            durableJobScopePredicateWithOwnerTransition(listingImports, data),
            sql`COALESCE(${listingImports.payload}->>'photoStatus', 'pending') <> 'failed'`,
          ),
        )
        .limit(1);
      if (!assignee) return null;

      const result = await db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`account-delete:${assignee.userId}`}, 0))`,
        );
        const [current] = await tx
          .select({
            userId: listingImports.userId,
            payload: listingImports.payload,
          })
          .from(listingImports)
          .where(
            and(
              eq(listingImports.id, importId),
              durableJobScopePredicateWithOwnerTransition(listingImports, data),
              eq(listingImports.userId, assignee.userId),
              sql`COALESCE(${listingImports.payload}->>'photoStatus', 'pending') <> 'failed'`,
            ),
          )
          .for('update');
        if (!current) return { retry: true as const };
        const r2Key = `uploads/${current.userId}/imports/${importId}/${uploadGeneration}/${index}-${hash8(keySeed)}.${ext}`;
        // Register the deterministic candidate before the request. An R2 PUT
        // can commit and still reject locally when its response is lost.
        // DELETE is idempotent, so every thrown path compensates this key.
        try {
          await putObject(r2Key, buffer, contentType);
          await deps.afterExternalWrite?.(r2Key);
          if (deps.persistUploadedObject) {
            await deps.persistUploadedObject({
              importId,
              userId: current.userId,
              sourceUrl: keySeed,
              r2Key,
            });
          } else {
            const currentPayload = current.payload as ListingImportPayload;
            const [persisted] = await tx
              .update(listingImports)
              .set({
                payload: {
                  ...currentPayload,
                  photoStatus: 'downloading',
                  downloadedPhotos: [
                    ...(currentPayload.downloadedPhotos ?? []),
                    { sourceUrl: keySeed, r2Key },
                  ],
                },
              })
              .where(
                and(
                  eq(listingImports.id, importId),
                  durableJobScopePredicateWithOwnerTransition(
                    listingImports,
                    data,
                  ),
                  eq(listingImports.userId, current.userId),
                  sql`COALESCE(${listingImports.payload}->>'photoStatus', 'pending') <> 'failed'`,
                ),
              )
              .returning({ id: listingImports.id });
            if (!persisted) {
              throw new Error('import deleted before photo key persistence');
            }
          }
        } catch (writeOrPersistErr) {
          await compensateCandidate(current.userId, r2Key);
          throw writeOrPersistErr;
        }
        return { retry: false as const, r2Key };
      });
      if (!result.retry) return result.r2Key;
    }
    // Assignment churned repeatedly. Failing closed leaves the job retryable
    // without creating an object outside deletion inventory.
    return null;
  };
  const activeImportFence = and(
    importFence,
    sql`COALESCE(${listingImports.payload}->>'photoStatus', 'pending') <> 'failed'`,
  );

  const payload = row.payload as ListingImportPayload;

  // JOB-02: idempotent skip when photos already landed (retry / re-publish must
  // not last-write-wins wipe a finished download unless force is set).
  if (payload.photoStatus === 'done' && !force) {
    console.log(
      `[import-photos] import ${importId} photoStatus=done, skipping (pass force to re-download)`,
    );
    return;
  }

  const sourceUrls = (payload.photos ?? []).slice(0, MAX_PHOTOS);

  if (sourceUrls.length === 0) {
    console.log(`[import-photos] import ${importId} has no photos, skipping`);
    return;
  }

  // Stamp the photo-phase start so the stale-import reaper can age this row from
  // when download actually began, not from createdAt (which may predate it).
  const [started] = await db
    .update(listingImports)
    .set({
      payload: {
        ...payload,
        photoStatus: 'downloading',
        photoPhaseStartedAt: new Date().toISOString(),
        downloadedPhotos: [],
      },
    })
    .where(activeImportFence)
    .returning({ id: listingImports.id });
  if (!started) return;

  const downloaded: Array<{ sourceUrl: string; r2Key: string }> = [];

  const persist = async (status: ListingImportPayload['photoStatus']) => {
    const current = await db
      .select({ payload: listingImports.payload })
      .from(listingImports)
      .where(activeImportFence);
    const base = (current[0]?.payload ?? payload) as ListingImportPayload;
    const [claimed] = await db
      .update(listingImports)
      .set({
        payload: { ...base, photoStatus: status, downloadedPhotos: downloaded },
      })
      .where(activeImportFence)
      .returning({ userId: listingImports.userId });
    return claimed;
  };

  // 1) Direct download — works for sources that serve photos to datacenter IPs.
  for (let i = 0; i < sourceUrls.length; i++) {
    const sourceUrl = sourceUrls[i]!;
    try {
      const r2Key = await downloadImageToR2(
        sourceUrl,
        sourceUrl,
        i,
        { importId, upload },
        imageFetch,
      );
      if (r2Key) {
        downloaded.push({ sourceUrl, r2Key });
        await persist('downloading');
        console.log(
          `[import-photos] ${importId} photo ${i + 1}/${sourceUrls.length}: ok → ${r2Key}`,
        );
      }
    } catch (err) {
      console.warn(
        `[import-photos] ${importId} photo ${i}: failed — ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // 2) Fallback — direct download got NOTHING usable (e.g. the source CDN
  // soft-blocked the datacenter IP). Re-fetch the photos through context.dev's
  // proxy, which materialises them onto its own CDN, then download those.
  if (downloaded.length === 0 && row.sourceUrl) {
    const allowed = allowedDomainsForSource(payload.source, row.sourceUrl);
    const pathHints =
      (PHOTO_PATH_HINTS as Record<string, readonly string[]>)[
        payload.source ?? ''
      ] ?? [];
    if (allowed.length > 0) {
      try {
        const hosted = await fetchHostedImages(
          row.sourceUrl,
          allowed,
          pathHints,
        );
        const slice = hosted.slice(0, MAX_PHOTOS);
        for (let j = 0; j < slice.length; j++) {
          const img = slice[j]!;
          try {
            const r2Key = await downloadImageToR2(
              img.hostedUrl,
              img.src,
              j,
              { importId, upload },
              imageFetch,
            );
            if (r2Key) {
              downloaded.push({ sourceUrl: img.src, r2Key });
              await persist('downloading');
            }
          } catch (err) {
            console.warn(
              `[import-photos] ${importId} context photo ${j}: failed — ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
        console.log(
          `[import-photos] ${importId} context.dev fallback: ${downloaded.length}/${slice.length} hosted photos stored`,
        );
      } catch (err) {
        console.warn(
          `[import-photos] ${importId} context.dev fallback failed — ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  const finalClaim = await persist(downloaded.length > 0 ? 'done' : 'failed');
  if (!finalClaim) return;

  console.log(
    `[import-photos] ${importId} finished: ${downloaded.length}/${sourceUrls.length} photos downloaded`,
  );

  // PIPE-11: zero usable photos is a terminal, non-throwing failure (retrying
  // would re-hit the same blocked CDNs). The BullMQ `failed` handler never
  // runs on this path, so email the agent here — same notify as the throw path.
  if (downloaded.length === 0) {
    try {
      const [owner] = await db
        .select({ email: users.email, locale: users.locale })
        .from(users)
        .where(eq(users.id, finalClaim.userId))
        .limit(1);
      if (owner?.email) {
        await sendImportFailed({
          to: owner.email,
          locale: owner.locale,
          sourceUrl: row.sourceUrl,
          reason: 'No photos could be downloaded',
        });
      }
    } catch (mailErr) {
      console.error('[import-photos] notifyImportFailed failed', mailErr);
    }
  }
}

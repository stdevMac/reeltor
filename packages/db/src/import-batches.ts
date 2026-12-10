/**
 * Bulk import from an agency profile URL: the batch row, its per-URL items,
 * and fan-out into scrape jobs.
 */
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from './client';
import {
  countWorkspaceImportsInCycle,
  resolveImportCycleStart,
  workspaceImportPredicate,
  type ImportCapWorkspace,
} from './import-cap-scope';
import { insertOutbox } from './job-outbox';
import {
  listingImportBatchItems,
  listingImportBatches,
  listingImports,
  orgMembers,
  users,
  type ListingImportBatch,
} from './schema';

export class ImportBatchWorkspaceAuthorizationError extends Error {
  readonly code = 'IMPORT_BATCH_WORKSPACE_AUTHORIZATION_CHANGED' as const;

  constructor() {
    super('workspace authorization changed before batch creation');
    this.name = 'ImportBatchWorkspaceAuthorizationError';
  }
}

export interface CreateImportBatchInput {
  userId: string;
  /** null = personal workspace. */
  orgId: string | null;
  profileUrl: string;
  source: string;
  now?: Date;
}

export async function createImportBatchWithExpandOutbox(
  input: CreateImportBatchInput,
): Promise<{ id: string }> {
  const now = input.now ?? new Date();
  return db.transaction(async (tx) => {
    const [actor] = await tx
      .select({ activeOrgId: users.activeOrgId })
      .from(users)
      .where(eq(users.id, input.userId))
      .for('update')
      .limit(1);
    if (!actor) throw new ImportBatchWorkspaceAuthorizationError();
    if ((actor.activeOrgId ?? null) !== input.orgId) {
      throw new ImportBatchWorkspaceAuthorizationError();
    }
    if (input.orgId !== null) {
      const [membership] = await tx
        .select({ role: orgMembers.role, status: orgMembers.status })
        .from(orgMembers)
        .where(
          and(
            eq(orgMembers.orgId, input.orgId),
            eq(orgMembers.userId, input.userId),
          ),
        )
        .for('update')
        .limit(1);
      if (membership?.status !== 'active' || membership.role === 'viewer') {
        throw new ImportBatchWorkspaceAuthorizationError();
      }
    }

    const [batch] = await tx
      .insert(listingImportBatches)
      .values({
        userId: input.userId,
        orgId: input.orgId,
        profileUrl: input.profileUrl,
        source: input.source,
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: listingImportBatches.id });
    if (!batch) throw new Error('failed to insert listing_import_batches row');

    await insertOutbox(tx, {
      topic: 'expand-import-batch',
      dedupeKey: `expand-import-batch_${batch.id}`,
      payload: {
        batchId: batch.id,
        userId: input.userId,
        orgId: input.orgId,
      },
      availableAt: now,
    });
    return { id: batch.id };
  });
}

export async function loadImportBatch(
  batchId: string,
  userId: string,
  orgId: string | null,
): Promise<ListingImportBatch | null> {
  const [row] = await db
    .select()
    .from(listingImportBatches)
    .where(
      and(
        eq(listingImportBatches.id, batchId),
        eq(listingImportBatches.userId, userId),
        orgId === null
          ? isNull(listingImportBatches.orgId)
          : eq(listingImportBatches.orgId, orgId),
      ),
    )
    .limit(1);
  return row ?? null;
}

export interface ImportBatchItemView {
  url: string;
  status: string;
  importStatus: string | null;
  failureCode: string | null;
}

export async function listImportBatchItems(
  batchId: string,
): Promise<ImportBatchItemView[]> {
  const rows = await db
    .select({
      url: listingImportBatchItems.url,
      status: listingImportBatchItems.status,
      importStatus: listingImports.status,
      failureCode: sql<
        string | null
      >`${listingImports.payload} ->> 'failureCode'`,
    })
    .from(listingImportBatchItems)
    .leftJoin(
      listingImports,
      eq(listingImports.id, listingImportBatchItems.importId),
    )
    .where(eq(listingImportBatchItems.batchId, batchId))
    .orderBy(listingImportBatchItems.url);
  return rows.map((r) => ({
    url: r.url,
    status: r.status,
    importStatus: r.importStatus ?? null,
    failureCode: r.importStatus === 'failed' ? (r.failureCode ?? 'unknown') : null,
  }));
}

export async function markImportBatchFailed(
  batchId: string,
  failureCode: string,
  now: Date = new Date(),
): Promise<void> {
  await db
    .update(listingImportBatches)
    .set({ status: 'failed', failureCode, updatedAt: now })
    .where(eq(listingImportBatches.id, batchId));
}

export interface FanOutImportBatchResult {
  queued: Array<{ importId: string; url: string; dedupeKey: string }>;
  skippedForCap: number;
  skippedAsDuplicate: number;
  cap: number | null;
  capRemaining: number | null;
  alreadyFannedOut: boolean;
}

function resolveOptionalImportCap(): number | null {
  const raw = process.env.MAX_IMPORTS_PER_MONTH;
  if (raw && /^\d+$/.test(raw)) {
    const parsed = Number(raw);
    if (parsed > 0) return parsed;
  }
  return null;
}

function batchWorkspace(batch: {
  userId: string;
  orgId: string | null;
}): ImportCapWorkspace {
  return { actorUserId: batch.userId, orgId: batch.orgId };
}

export async function fanOutImportBatch(input: {
  batchId: string;
  urls: string[];
  now?: Date;
  maxImportsPerCycle?: number | null;
}): Promise<FanOutImportBatchResult> {
  const now = input.now ?? new Date();
  const cap =
    input.maxImportsPerCycle !== undefined
      ? input.maxImportsPerCycle
      : resolveOptionalImportCap();

  return db.transaction(async (tx) => {
    const [batch] = await tx
      .select()
      .from(listingImportBatches)
      .where(eq(listingImportBatches.id, input.batchId))
      .for('update')
      .limit(1);
    if (!batch) throw new Error(`import batch not found: ${input.batchId}`);

    if (batch.status === 'queued' || batch.status === 'failed') {
      const existing = await tx
        .select({
          url: listingImportBatchItems.url,
          importId: listingImportBatchItems.importId,
        })
        .from(listingImportBatchItems)
        .where(
          and(
            eq(listingImportBatchItems.batchId, batch.id),
            eq(listingImportBatchItems.status, 'queued'),
          ),
        );
      return {
        queued: existing
          .filter((r): r is { url: string; importId: string } =>
            r.importId !== null,
          )
          .map((r) => ({
            importId: r.importId,
            url: r.url,
            dedupeKey: `scrape-listing_${r.importId}`,
          })),
        skippedForCap: batch.skippedCount,
        skippedAsDuplicate: 0,
        cap,
        capRemaining: null,
        alreadyFannedOut: true,
      };
    }

    const [actor] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, batch.userId))
      .for('update')
      .limit(1);
    if (!actor) throw new Error(`import batch actor missing: ${batch.userId}`);

    const unique: string[] = [];
    const seen = new Set<string>();
    for (const url of input.urls) {
      if (seen.has(url)) continue;
      seen.add(url);
      unique.push(url);
    }

    const workspace = batchWorkspace(batch);
    const scope = workspaceImportPredicate(workspace);

    const existingRows = unique.length
      ? await tx
          .select({ url: listingImports.sourceUrl })
          .from(listingImports)
          .where(
            and(
              scope,
              inArray(listingImports.sourceUrl, unique),
              sql`${listingImports.status} <> 'failed'`,
            ),
          )
      : [];
    const already = new Set(existingRows.map((r) => r.url));

    let capRemaining: number | null = null;
    if (cap !== null) {
      const cycleStart = await resolveImportCycleStart(workspace, tx, now);
      const used = await countWorkspaceImportsInCycle(workspace, cycleStart, tx);
      capRemaining = Math.max(0, cap - used);
    }

    const queued: FanOutImportBatchResult['queued'] = [];
    let skippedForCap = 0;
    let skippedAsDuplicate = 0;

    for (const url of unique) {
      if (already.has(url)) {
        skippedAsDuplicate += 1;
        await tx
          .insert(listingImportBatchItems)
          .values({ batchId: batch.id, url, status: 'skipped_duplicate' })
          .onConflictDoNothing();
        continue;
      }
      if (capRemaining !== null && queued.length >= capRemaining) {
        skippedForCap += 1;
        await tx
          .insert(listingImportBatchItems)
          .values({ batchId: batch.id, url, status: 'skipped_cap' })
          .onConflictDoNothing();
        continue;
      }
      const [imp] = await tx
        .insert(listingImports)
        .values({
          userId: batch.userId,
          orgId: batch.orgId,
          sourceUrl: url,
          payload: {},
          status: 'pending',
          batchId: batch.id,
        })
        .returning({ id: listingImports.id });
      if (!imp) throw new Error('failed to insert listing_imports row');
      await tx
        .insert(listingImportBatchItems)
        .values({
          batchId: batch.id,
          url,
          status: 'queued',
          importId: imp.id,
        })
        .onConflictDoNothing();
      await insertOutbox(tx, {
        topic: 'scrape-listing',
        dedupeKey: `scrape-listing_${imp.id}`,
        payload: {
          importId: imp.id,
          userId: batch.userId,
          orgId: batch.orgId,
          url,
        },
        availableAt: now,
      });
      queued.push({
        importId: imp.id,
        url,
        dedupeKey: `scrape-listing_${imp.id}`,
      });
    }

    await tx
      .update(listingImportBatches)
      .set({
        status: 'queued',
        requestedCount: unique.length,
        queuedCount: queued.length,
        skippedCount: skippedForCap + skippedAsDuplicate,
        updatedAt: now,
      })
      .where(eq(listingImportBatches.id, batch.id));

    return {
      queued,
      skippedForCap,
      skippedAsDuplicate,
      cap,
      capRemaining,
      alreadyFannedOut: false,
    };
  });
}

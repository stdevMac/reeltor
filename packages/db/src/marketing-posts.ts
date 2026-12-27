import { createHash, createHmac, randomUUID } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
} from "drizzle-orm";
import { db } from "./client";
import {
  actorRecordPredicate,
  aggregateRecordPredicate,
  lockWorkspaceTransition,
  resolveWorkspaceScope,
  type WorkspaceScope,
} from "./workspace-scope";
import {
  acquireWorkspaceMutationLease,
  beginProviderMutation,
  finalizeWorkspaceMutation,
  markProviderOutcomeUnknown,
  reapWorkspaceMutationFence,
  updateProviderMutation,
  WorkspaceMutationLeaseLostError,
  WorkspaceMutationViewerError,
  type WorkspaceMutationLease,
} from "./workspace-mutation-fence";
import {
  marketingGenerationLocks,
  marketingGenerationReconciliations,
  marketingPostAssets,
  marketingPosts,
  users,
  workspaceMutationFences,
  type MarketingGenerationReconciliationOutcome,
  type MarketingGenerationPersistedProviderOperation,
  type MarketingGenerationProviderOperation,
  type MarketingGenerationProviderStage,
  type MarketingPost,
  type MarketingPostAsset,
} from "./schema";

export interface MarketingPostPackage extends MarketingPost {
  assets: MarketingPostAsset[];
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type MarketingGenerationSettlementCallback<T> = (
  tx: Transaction,
  scope: WorkspaceScope,
) => Promise<T>;

function groupPackages(
  rows: Array<{ post: MarketingPost; asset: MarketingPostAsset | null }>,
): MarketingPostPackage[] {
  const map = new Map<string, MarketingPostPackage>();
  for (const row of rows) {
    let pkg = map.get(row.post.id);
    if (!pkg) {
      pkg = { ...row.post, assets: [] };
      map.set(row.post.id, pkg);
    }
    if (row.asset) pkg.assets.push(row.asset);
  }
  return [...map.values()];
}

export async function listMarketingPostPackagesForAgent(
  userId: string,
): Promise<MarketingPostPackage[]> {
  const scope = await resolveWorkspaceScope(userId);
  const rows = await db
    .select({ post: marketingPosts, asset: marketingPostAssets })
    .from(marketingPosts)
    .leftJoin(
      marketingPostAssets,
      eq(marketingPostAssets.postId, marketingPosts.id),
    )
    .where(aggregateRecordPredicate(scope, marketingPosts))
    .orderBy(desc(marketingPosts.createdAt), asc(marketingPostAssets.aspect));
  return groupPackages(rows);
}

export async function getMarketingPostPackageForAgent(
  userId: string,
  postId: string,
  capturedScope?: WorkspaceScope,
): Promise<MarketingPostPackage | null> {
  const scope = capturedScope ?? (await resolveWorkspaceScope(userId));
  const rows = await db
    .select({ post: marketingPosts, asset: marketingPostAssets })
    .from(marketingPosts)
    .leftJoin(
      marketingPostAssets,
      eq(marketingPostAssets.postId, marketingPosts.id),
    )
    .where(
      and(
        actorRecordPredicate(scope, marketingPosts),
        eq(marketingPosts.id, postId),
      ),
    )
    .orderBy(asc(marketingPostAssets.aspect));
  return groupPackages(rows)[0] ?? null;
}

interface MarketingReminderPostBase {
  id: string;
  userId: string;
  userEmail: string;
  userLocale: string | null;
  caption: string | null;
  template: string;
  scheduledAt: Date | null;
}

export interface DueMarketingReminderPost extends MarketingReminderPostBase {
  reminderClaimToken: string | null;
}

export interface ClaimedMarketingReminderPost extends MarketingReminderPostBase {
  reminderClaimToken: string;
}

const REMINDER_CLAIM_TTL_MS = 15 * 60 * 1000;
const GENERATION_LOCK_TTL_MS = 10 * 60 * 1000;
const GENERATION_RESERVED_TTL_MS = 10 * 60 * 1000;
const GENERATION_PROVIDER_TTL_MS = 30 * 60 * 1000;

function staleReminderClaimBefore(now: Date): Date {
  return new Date(now.getTime() - REMINDER_CLAIM_TTL_MS);
}

function staleGenerationLockBefore(now: Date): Date {
  return new Date(now.getTime() - GENERATION_LOCK_TTL_MS);
}

function dueReminderPredicate(now: Date, staleClaimBefore: Date) {
  return and(
    eq(marketingPosts.status, "scheduled"),
    lte(marketingPosts.scheduledAt, now),
    isNull(marketingPosts.reminderSentAt),
    or(
      isNull(marketingPosts.reminderClaimedAt),
      lte(marketingPosts.reminderClaimedAt, staleClaimBefore),
    ),
  );
}

export async function listDueMarketingReminderPosts(args: {
  now: Date;
  staleClaimBefore?: Date;
}): Promise<DueMarketingReminderPost[]> {
  return db
    .select({
      id: marketingPosts.id,
      userId: marketingPosts.userId,
      userEmail: users.email,
      userLocale: users.locale,
      caption: marketingPosts.caption,
      template: marketingPosts.template,
      scheduledAt: marketingPosts.scheduledAt,
      reminderClaimToken: marketingPosts.reminderClaimToken,
    })
    .from(marketingPosts)
    .innerJoin(users, eq(users.id, marketingPosts.userId))
    .where(
      dueReminderPredicate(
        args.now,
        args.staleClaimBefore ?? staleReminderClaimBefore(args.now),
      ),
    )
    .orderBy(asc(marketingPosts.scheduledAt));
}

export async function claimDueMarketingReminderPosts(args: {
  now: Date;
  claimToken?: string;
  staleClaimBefore?: Date;
}): Promise<ClaimedMarketingReminderPost[]> {
  const claimToken = args.claimToken ?? randomUUID();
  const claimed = await db
    .update(marketingPosts)
    .set({
      reminderClaimedAt: args.now,
      reminderClaimToken: claimToken,
    })
    .where(
      dueReminderPredicate(
        args.now,
        args.staleClaimBefore ?? staleReminderClaimBefore(args.now),
      ),
    )
    .returning({
      id: marketingPosts.id,
      userId: marketingPosts.userId,
      caption: marketingPosts.caption,
      template: marketingPosts.template,
      scheduledAt: marketingPosts.scheduledAt,
      reminderClaimToken: marketingPosts.reminderClaimToken,
    });

  if (claimed.length === 0) return [];

  const userIds = [...new Set(claimed.map((post) => post.userId))];
  const userRows = await db
    .select({ id: users.id, email: users.email, locale: users.locale })
    .from(users)
    .where(inArray(users.id, userIds));
  const usersById = new Map(userRows.map((user) => [user.id, user]));

  return claimed.flatMap((post) => {
    const user = usersById.get(post.userId);
    if (!user) return [];
    return {
      ...post,
      reminderClaimToken: post.reminderClaimToken ?? claimToken,
      userEmail: user.email,
      userLocale: user.locale,
    };
  });
}

export async function markMarketingReminderSent(
  postId: string,
  sentAt: Date,
  claimToken?: string,
): Promise<void> {
  const setSent = {
    reminderSentAt: sentAt,
    reminderClaimedAt: null,
    reminderClaimToken: null,
  };
  if (claimToken) {
    await db
      .update(marketingPosts)
      .set(setSent)
      .where(
        and(
          eq(marketingPosts.id, postId),
          isNull(marketingPosts.reminderSentAt),
          eq(marketingPosts.reminderClaimToken, claimToken),
        ),
      );
    return;
  }

  await db
    .update(marketingPosts)
    .set(setSent)
    .where(
      and(eq(marketingPosts.id, postId), isNull(marketingPosts.reminderSentAt)),
    );
}

export async function releaseMarketingReminderClaim(
  postId: string,
  claimToken: string,
): Promise<void> {
  await db
    .update(marketingPosts)
    .set({
      reminderClaimedAt: null,
      reminderClaimToken: null,
    })
    .where(
      and(
        eq(marketingPosts.id, postId),
        isNull(marketingPosts.reminderSentAt),
        eq(marketingPosts.reminderClaimToken, claimToken),
      ),
    );
}

export interface MarketingGenerationIntent {
  generationToken: string;
  requestId: string;
  scope: WorkspaceScope;
  workspaceLease: WorkspaceMutationLease;
}

export class MarketingGenerationRequestAlreadySucceededError extends Error {
  constructor() {
    super("marketing generation request was confirmed successful");
    this.name = "MarketingGenerationRequestAlreadySucceededError";
  }
}

export class MarketingGenerationSettlementRequiredError extends Error {
  constructor() {
    super("marketing generation requires operator settlement");
    this.name = "MarketingGenerationSettlementRequiredError";
  }
}

function generationOperationKey(generationToken: string): string {
  const reference = opaqueReference(generationToken);
  return `marketing-generation:${reference}`;
}

function opaqueReference(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function retainedReferenceKeys(): string[] {
  const configured = process.env.MARKETING_RETENTION_HMAC_KEY?.trim();
  // Unset is a supported configuration (only AUTH_SECRET is required), so use
  // AUTH_SECRET like deploy/docker-compose.yml does.
  const current =
    configured && configured !== "placeholder"
      ? configured
      : process.env.AUTH_SECRET?.trim();
  if (!current || current === "placeholder" || current.length < 32) {
    throw new Error(
      "MARKETING_RETENTION_HMAC_KEY must be a stable secret of at least 32 characters",
    );
  }
  const oldKeys = (process.env.MARKETING_RETENTION_HMAC_OLD_KEYS ?? "")
    .split(",")
    .map((key) => key.trim())
    .filter(Boolean);
  if (oldKeys.some((key) => key.length < 32 || key === "placeholder")) {
    throw new Error(
      "MARKETING_RETENTION_HMAC_OLD_KEYS entries must be secrets of at least 32 characters",
    );
  }
  return [...new Set([current, ...oldKeys])];
}

function protectedReference(
  domain: string,
  value: string,
  key = retainedReferenceKeys()[0]!,
): string {
  return `v2:${createHmac("sha256", key)
    .update(`reeltor:${domain}:v2\0`)
    .update(value)
    .digest("hex")}`;
}

function requestReference(requestId: string): string {
  return protectedReference("marketing-request", requestId);
}

function requestReferenceCandidates(requestId: string): string[] {
  return retainedReferenceKeys().map((key) =>
    protectedReference("marketing-request", requestId, key),
  );
}

async function deleteExactMarketingGenerationLock(
  tx: Transaction,
  intent: MarketingGenerationIntent,
): Promise<void> {
  const deleted = await tx
    .delete(marketingGenerationLocks)
    .where(
      and(
        eq(marketingGenerationLocks.id, intent.generationToken),
        eq(marketingGenerationLocks.userId, intent.workspaceLease.userId),
        eq(marketingGenerationLocks.requestId, intent.requestId),
        eq(
          marketingGenerationLocks.workspaceLeaseToken,
          intent.workspaceLease.leaseToken,
        ),
      ),
    )
    .returning({ id: marketingGenerationLocks.id });
  if (deleted.length !== 1) throw new WorkspaceMutationLeaseLostError();
}

export async function acquireMarketingGenerationLock(args: {
  userId: string;
  scope: WorkspaceScope;
  requestId: string;
  now: Date;
  staleLockBefore?: Date;
}): Promise<MarketingGenerationIntent | null> {
  const staleLockBefore =
    args.staleLockBefore ?? staleGenerationLockBefore(args.now);
  const nowIso = args.now.toISOString();
  const staleLockBeforeIso = staleLockBefore.toISOString();
  const generationToken = randomUUID();
  // Resolve and fence authority before changing the domain lock. This order
  // prevents a stale domain takeover from replacing the prior token while a
  // still-live common lease rejects the new attempt.
  const workspaceLease = await acquireWorkspaceMutationLease(args.userId, {
    kind: "marketing_generation",
    operationKey: generationOperationKey(generationToken),
    reservedTtlMs: GENERATION_RESERVED_TTL_MS,
  });
  try {
    const acquired = await db.transaction(async (tx) => {
      await lockWorkspaceTransition(tx, args.userId);
      const [confirmedSuccess] = await tx
        .select({
          generationReference:
            marketingGenerationReconciliations.generationReference,
        })
        .from(marketingGenerationReconciliations)
        .where(
          and(
            eq(marketingGenerationReconciliations.userId, args.userId),
            or(
              inArray(
                marketingGenerationReconciliations.requestReference,
                requestReferenceCandidates(args.requestId),
              ),
              and(
                sql`${marketingGenerationReconciliations.requestReference} NOT LIKE 'v2:%'`,
                eq(
                  marketingGenerationReconciliations.requestReference,
                  opaqueReference(args.requestId),
                ),
              ),
            ),
            eq(marketingGenerationReconciliations.outcome, "confirmed_success"),
          ),
        )
        .limit(1);
      if (confirmedSuccess) {
        throw new MarketingGenerationRequestAlreadySucceededError();
      }
      const rows =
        workspaceLease.scope.kind === "personal"
          ? await tx.execute<{ id: string }>(sql`
      WITH lock_attempt AS (
        INSERT INTO marketing_generation_locks (
          id, user_id, request_id, locked_at,
          workspace_lease_token, workspace_authority_epoch
        )
        VALUES (
          ${generationToken}::uuid, ${args.userId}::uuid, ${args.requestId},
          ${nowIso}::timestamptz, ${workspaceLease.leaseToken}::uuid,
          ${workspaceLease.authorityEpoch}
        )
        ON CONFLICT (user_id) WHERE org_id IS NULL DO UPDATE
          SET id = EXCLUDED.id,
              request_id = EXCLUDED.request_id,
              locked_at = EXCLUDED.locked_at,
              workspace_lease_token = EXCLUDED.workspace_lease_token,
              workspace_authority_epoch = EXCLUDED.workspace_authority_epoch
          WHERE marketing_generation_locks.provider_started_at IS NULL
            AND marketing_generation_locks.locked_at <= ${staleLockBeforeIso}::timestamptz
        RETURNING id
      )
      SELECT id FROM lock_attempt
    `)
          : await tx.execute<{ id: string }>(sql`
      WITH lock_attempt AS (
        INSERT INTO marketing_generation_locks (
          id, user_id, org_id, request_id, locked_at,
          workspace_lease_token, workspace_authority_epoch
        )
        VALUES (
          ${generationToken}::uuid, ${args.userId}::uuid,
          ${workspaceLease.scope.orgId}::uuid, ${args.requestId},
          ${nowIso}::timestamptz, ${workspaceLease.leaseToken}::uuid,
          ${workspaceLease.authorityEpoch}
        )
        ON CONFLICT (org_id, user_id) WHERE org_id IS NOT NULL DO UPDATE
          SET id = EXCLUDED.id,
              request_id = EXCLUDED.request_id,
              locked_at = EXCLUDED.locked_at,
              workspace_lease_token = EXCLUDED.workspace_lease_token,
              workspace_authority_epoch = EXCLUDED.workspace_authority_epoch
          WHERE marketing_generation_locks.provider_started_at IS NULL
            AND marketing_generation_locks.locked_at <= ${staleLockBeforeIso}::timestamptz
        RETURNING id
      )
      SELECT id FROM lock_attempt
    `);
      return rows[0]?.id ?? null;
    });
    if (!acquired) {
      await finalizeWorkspaceMutation(workspaceLease, async () => undefined);
      return null;
    }
    return {
      generationToken: acquired,
      requestId: args.requestId,
      scope: workspaceLease.scope,
      workspaceLease,
    };
  } catch (error) {
    try {
      await finalizeWorkspaceMutation(workspaceLease, async (tx) => {
        await tx
          .delete(marketingGenerationLocks)
          .where(
            and(
              eq(marketingGenerationLocks.id, generationToken),
              eq(marketingGenerationLocks.userId, args.userId),
              eq(marketingGenerationLocks.requestId, args.requestId),
              eq(
                marketingGenerationLocks.workspaceLeaseToken,
                workspaceLease.leaseToken,
              ),
              isNull(marketingGenerationLocks.providerStartedAt),
            ),
          );
      });
    } catch {
      // Preserve the original error. If provider state somehow advanced, the
      // surviving common/domain pair remains fail-closed for recovery.
    }
    throw error;
  }
}

/** Mark the exact durable intent immediately before the first provider call. */
export async function markMarketingGenerationProviderStarted(args: {
  intent: MarketingGenerationIntent;
  startedAt: Date;
  stage?: MarketingGenerationProviderStage;
  operation?: MarketingGenerationProviderOperation;
}): Promise<WorkspaceScope> {
  const stage = args.stage ?? "campaign_provider";
  const operation =
    args.operation ??
    (stage === "touchup_provider"
      ? "touchup"
      : stage === "campaign_provider"
        ? "campaign_brief"
        : null);
  return beginProviderMutation(
    args.intent.workspaceLease,
    { providerTtlMs: GENERATION_PROVIDER_TTL_MS },
    async (tx, scope) => {
      const [row] = await tx
        .update(marketingGenerationLocks)
        .set({
          providerStartedAt: args.startedAt,
          providerStage: stage,
          providerOperation: operation,
        })
        .where(
          and(
            eq(marketingGenerationLocks.id, args.intent.generationToken),
            eq(
              marketingGenerationLocks.userId,
              args.intent.workspaceLease.userId,
            ),
            eq(marketingGenerationLocks.requestId, args.intent.requestId),
            eq(
              marketingGenerationLocks.workspaceLeaseToken,
              args.intent.workspaceLease.leaseToken,
            ),
            eq(
              marketingGenerationLocks.workspaceAuthorityEpoch,
              args.intent.workspaceLease.authorityEpoch,
            ),
            actorRecordPredicate(scope, marketingGenerationLocks),
            isNull(marketingGenerationLocks.providerStartedAt),
          ),
        )
        .returning({ id: marketingGenerationLocks.id });
      if (!row) throw new WorkspaceMutationLeaseLostError();
      return scope;
    },
  );
}

/** Advance an active provider flow to the next egress boundary. */
export async function advanceMarketingGenerationProviderStage(args: {
  intent: MarketingGenerationIntent;
  stage: Extract<
    MarketingGenerationProviderStage,
    "touchup_provider" | "campaign_provider"
  >;
}): Promise<WorkspaceScope> {
  return updateProviderMutation(
    args.intent.workspaceLease,
    async (tx, scope) => {
      const [row] = await tx
        .update(marketingGenerationLocks)
        .set({
          providerStage: args.stage,
          providerOperation:
            args.stage === "touchup_provider" ? "touchup" : "campaign_brief",
        })
        .where(
          and(
            eq(marketingGenerationLocks.id, args.intent.generationToken),
            eq(
              marketingGenerationLocks.userId,
              args.intent.workspaceLease.userId,
            ),
            eq(marketingGenerationLocks.requestId, args.intent.requestId),
            eq(
              marketingGenerationLocks.workspaceLeaseToken,
              args.intent.workspaceLease.leaseToken,
            ),
            eq(
              marketingGenerationLocks.workspaceAuthorityEpoch,
              args.intent.workspaceLease.authorityEpoch,
            ),
            actorRecordPredicate(scope, marketingGenerationLocks),
            eq(marketingGenerationLocks.providerStage, "touchup_provider"),
          ),
        )
        .returning({ id: marketingGenerationLocks.id });
      if (!row) throw new WorkspaceMutationLeaseLostError();
      return scope;
    },
  );
}

const CAMPAIGN_OPERATION_PREDECESSOR: Record<
  Extract<
    MarketingGenerationProviderOperation,
    | "campaign_copy_recommended"
    | "campaign_copy_emotional"
    | "campaign_copy_direct"
  >,
  MarketingGenerationProviderOperation
> = {
  campaign_copy_recommended: "campaign_brief",
  campaign_copy_emotional: "campaign_copy_recommended",
  campaign_copy_direct: "campaign_copy_emotional",
};

/** Advance to one exact, serial campaign HTTP request before its egress. */
export async function markMarketingGenerationCampaignOperation(args: {
  intent: MarketingGenerationIntent;
  operation: keyof typeof CAMPAIGN_OPERATION_PREDECESSOR;
}): Promise<WorkspaceScope> {
  return updateProviderMutation(
    args.intent.workspaceLease,
    async (tx, scope) => {
      const [row] = await tx
        .update(marketingGenerationLocks)
        .set({ providerOperation: args.operation })
        .where(
          and(
            eq(marketingGenerationLocks.id, args.intent.generationToken),
            eq(
              marketingGenerationLocks.userId,
              args.intent.workspaceLease.userId,
            ),
            eq(marketingGenerationLocks.requestId, args.intent.requestId),
            eq(
              marketingGenerationLocks.workspaceLeaseToken,
              args.intent.workspaceLease.leaseToken,
            ),
            eq(
              marketingGenerationLocks.workspaceAuthorityEpoch,
              args.intent.workspaceLease.authorityEpoch,
            ),
            actorRecordPredicate(scope, marketingGenerationLocks),
            eq(marketingGenerationLocks.providerStage, "campaign_provider"),
            eq(
              marketingGenerationLocks.providerOperation,
              CAMPAIGN_OPERATION_PREDECESSOR[args.operation],
            ),
          ),
        )
        .returning({ id: marketingGenerationLocks.id });
      if (!row) throw new WorkspaceMutationLeaseLostError();
      return scope;
    },
  );
}

export async function settleMarketingGenerationKnownFailure(
  intent: MarketingGenerationIntent,
): Promise<void> {
  await finalizeWorkspaceMutation(
    intent.workspaceLease,
    async (tx, liveValidatedScope) => {
      const [durableIntent] = await tx
        .select({ id: marketingGenerationLocks.id })
        .from(marketingGenerationLocks)
        .where(
          and(
            eq(marketingGenerationLocks.id, intent.generationToken),
            eq(
              marketingGenerationLocks.userId,
              intent.workspaceLease.userId,
            ),
            eq(marketingGenerationLocks.requestId, intent.requestId),
            eq(
              marketingGenerationLocks.workspaceLeaseToken,
              intent.workspaceLease.leaseToken,
            ),
            eq(
              marketingGenerationLocks.workspaceAuthorityEpoch,
              intent.workspaceLease.authorityEpoch,
            ),
            actorRecordPredicate(liveValidatedScope, marketingGenerationLocks),
          ),
        )
        .for("update")
        .limit(1);
      if (!durableIntent) throw new WorkspaceMutationLeaseLostError();
      await deleteExactMarketingGenerationLock(tx, intent);
    },
  );
}

export async function finalizeMarketingGeneration<T>(
  intent: MarketingGenerationIntent,
  callback: MarketingGenerationSettlementCallback<T>,
): Promise<T> {
  return finalizeWorkspaceMutation(
    intent.workspaceLease,
    async (tx, liveValidatedScope) => {
      const [durableIntent] = await tx
        .select({ id: marketingGenerationLocks.id })
        .from(marketingGenerationLocks)
        .where(
          and(
            eq(marketingGenerationLocks.id, intent.generationToken),
            eq(marketingGenerationLocks.userId, intent.workspaceLease.userId),
            eq(marketingGenerationLocks.requestId, intent.requestId),
            eq(
              marketingGenerationLocks.workspaceLeaseToken,
              intent.workspaceLease.leaseToken,
            ),
            eq(
              marketingGenerationLocks.workspaceAuthorityEpoch,
              intent.workspaceLease.authorityEpoch,
            ),
            actorRecordPredicate(liveValidatedScope, marketingGenerationLocks),
            sql`${marketingGenerationLocks.providerStartedAt} IS NOT NULL`,
          ),
        )
        .for("update")
        .limit(1);
      if (!durableIntent) throw new WorkspaceMutationLeaseLostError();
      const result = await callback(tx, liveValidatedScope);
      await deleteExactMarketingGenerationLock(tx, intent);
      return result;
    },
  );
}

export async function markMarketingGenerationOutcomeUnknown(
  intent: MarketingGenerationIntent,
): Promise<void> {
  await markProviderOutcomeUnknown(intent.workspaceLease);
}

export type MarketingGenerationOperatorEntry = {
  state:
    | "provider_in_flight"
    | "resolution_required"
    | "legacy_resolution_required";
  generationReference: string;
  requestReference: string;
  authorityEpoch: string | null;
  leaseReference: string | null;
  lockedAt: Date;
  providerStartedAt: Date;
  stage: MarketingGenerationProviderStage | null;
  operation: MarketingGenerationPersistedProviderOperation | null;
  scope: { kind: "personal" } | { kind: "organization"; orgId: string };
};

export type MarketingGenerationOperatorStatus = {
  state: "idle" | "active" | "recovery_required";
  generations: MarketingGenerationOperatorEntry[];
};

export class MarketingGenerationReconciliationLostError extends Error {
  constructor() {
    super("marketing generation reconciliation reference is stale");
    this.name = "MarketingGenerationReconciliationLostError";
  }
}

export class MarketingGenerationReconciliationConflictError extends Error {
  constructor() {
    super("marketing generation was reconciled with different evidence");
    this.name = "MarketingGenerationReconciliationConflictError";
  }
}

export async function getMarketingGenerationOperatorStatus(
  userId: string,
): Promise<MarketingGenerationOperatorStatus> {
  // Persist provider_in_flight expiry as resolution_required before exposing
  // status so operator decisions never race an implicit TTL takeover.
  await reapWorkspaceMutationFence(userId);
  const [locks, fences] = await Promise.all([
    db
      .select()
      .from(marketingGenerationLocks)
      .where(
        and(
          eq(marketingGenerationLocks.userId, userId),
          isNotNull(marketingGenerationLocks.providerStartedAt),
        ),
      ),
    db
      .select()
      .from(workspaceMutationFences)
      .where(eq(workspaceMutationFences.userId, userId))
      .limit(1),
  ]);
  const fence = fences[0] ?? null;
  const generations = locks.map((lock): MarketingGenerationOperatorEntry => {
    const leaseReference = lock.workspaceLeaseToken
      ? opaqueReference(lock.workspaceLeaseToken)
      : null;
    const exactFence = Boolean(
      lock.workspaceLeaseToken &&
      lock.workspaceAuthorityEpoch !== null &&
      fence?.leaseToken === lock.workspaceLeaseToken &&
      fence.authorityEpoch === lock.workspaceAuthorityEpoch &&
      fence.kind === "marketing_generation",
    );
    const state =
      exactFence && fence?.phase === "provider_in_flight"
        ? "provider_in_flight"
        : exactFence && fence?.phase === "resolution_required"
          ? "resolution_required"
          : "legacy_resolution_required";
    return {
      state,
      generationReference: opaqueReference(lock.id),
      requestReference: requestReference(lock.requestId),
      authorityEpoch: lock.workspaceAuthorityEpoch?.toString() ?? null,
      leaseReference,
      lockedAt: lock.lockedAt,
      providerStartedAt: lock.providerStartedAt!,
      stage: lock.providerStage,
      operation: lock.providerOperation,
      scope: lock.orgId
        ? { kind: "organization", orgId: lock.orgId }
        : { kind: "personal" },
    };
  });
  return {
    state:
      generations.length === 0
        ? "idle"
        : generations.some((entry) => entry.state !== "provider_in_flight")
          ? "recovery_required"
          : "active",
    generations,
  };
}

export interface ReconcileMarketingGenerationOperatorInput {
  userId: string;
  generationReference: string;
  authorityEpoch: string | null;
  leaseReference: string | null;
  outcome: MarketingGenerationReconciliationOutcome;
  reason: string;
  actor: { userId: string; email: string };
}

function validateReconciliationInput(
  input: ReconcileMarketingGenerationOperatorInput,
): { reason: string; authorityEpoch: bigint | null } {
  const reason = input.reason.trim();
  if (reason.length < 12 || reason.length > 500 || /[\r\n\0]/.test(reason)) {
    throw new Error(
      "reconciliation reason must be 12-500 single-line characters",
    );
  }
  if (
    !/^[a-f0-9]{64}$/.test(input.generationReference) ||
    (input.leaseReference !== null &&
      !/^[a-f0-9]{64}$/.test(input.leaseReference)) ||
    input.actor.email.length < 3 ||
    input.actor.email.length > 320
  ) {
    throw new MarketingGenerationReconciliationLostError();
  }
  if (input.authorityEpoch === null) return { reason, authorityEpoch: null };
  try {
    return { reason, authorityEpoch: BigInt(input.authorityEpoch) };
  } catch {
    throw new MarketingGenerationReconciliationLostError();
  }
}

function sameReceipt(
  receipt: typeof marketingGenerationReconciliations.$inferSelect,
  input: ReconcileMarketingGenerationOperatorInput,
  reason: string,
  authorityEpoch: bigint | null,
): boolean {
  return (
    receipt.outcome === input.outcome &&
    receipt.reason === reason &&
    receipt.workspaceAuthorityEpoch === authorityEpoch &&
    (receipt.workspaceLeaseReference ?? null) === input.leaseReference
  );
}

async function existingReconciliation(
  executor: Transaction | typeof db,
  input: ReconcileMarketingGenerationOperatorInput,
) {
  const [receipt] = await executor
    .select()
    .from(marketingGenerationReconciliations)
    .where(
      and(
        eq(
          marketingGenerationReconciliations.generationReference,
          input.generationReference,
        ),
        eq(marketingGenerationReconciliations.userId, input.userId),
      ),
    )
    .limit(1);
  return receipt ?? null;
}

export async function reconcileMarketingGenerationOperator(
  input: ReconcileMarketingGenerationOperatorInput,
): Promise<{ status: "reconciled" | "already_reconciled" }> {
  const { reason, authorityEpoch } = validateReconciliationInput(input);
  const prior = await existingReconciliation(db, input);
  if (prior) {
    if (sameReceipt(prior, input, reason, authorityEpoch)) {
      return { status: "already_reconciled" };
    }
    throw new MarketingGenerationReconciliationConflictError();
  }

  try {
    return await db.transaction(async (tx) => {
      await lockWorkspaceTransition(tx, input.userId);
      const racedReceipt = await existingReconciliation(tx, input);
      if (racedReceipt) {
        if (sameReceipt(racedReceipt, input, reason, authorityEpoch)) {
          return { status: "already_reconciled" as const };
        }
        throw new MarketingGenerationReconciliationConflictError();
      }

      const locks = await tx
        .select()
        .from(marketingGenerationLocks)
        .where(
          and(
            eq(marketingGenerationLocks.userId, input.userId),
            isNotNull(marketingGenerationLocks.providerStartedAt),
          ),
        )
        .for("update");
      const lock = locks.find(
        (candidate) =>
          opaqueReference(candidate.id) === input.generationReference,
      );
      if (!lock) throw new MarketingGenerationReconciliationLostError();
      const [fence] = await tx
        .select()
        .from(workspaceMutationFences)
        .where(eq(workspaceMutationFences.userId, input.userId))
        .for("update")
        .limit(1);
      const bound =
        lock.workspaceLeaseToken !== null &&
        lock.workspaceAuthorityEpoch !== null;
      const exactFence = Boolean(
        bound &&
        fence?.leaseToken === lock.workspaceLeaseToken &&
        fence.authorityEpoch === lock.workspaceAuthorityEpoch &&
        fence.kind === "marketing_generation" &&
        fence.phase === "resolution_required",
      );

      if (bound) {
        if (
          authorityEpoch !== lock.workspaceAuthorityEpoch ||
          input.leaseReference !== opaqueReference(lock.workspaceLeaseToken!)
        ) {
          throw new MarketingGenerationReconciliationLostError();
        }
        if (!exactFence && fence?.phase) {
          throw new MarketingGenerationReconciliationLostError();
        }
        if (exactFence) {
          const liveScope = await resolveWorkspaceScope(input.userId, tx);
          const scopeMatches = lock.orgId
            ? liveScope.kind === "organization" &&
              liveScope.orgId === lock.orgId &&
              liveScope.role !== "viewer" &&
              fence!.capturedScopeKind === "organization" &&
              fence!.capturedOrgId === lock.orgId &&
              fence!.capturedRole === liveScope.role
            : liveScope.kind === "personal" &&
              fence!.capturedScopeKind === "personal";
          if (!scopeMatches) {
            throw new MarketingGenerationReconciliationLostError();
          }
        }
      } else if (
        authorityEpoch !== null ||
        input.leaseReference !== null ||
        fence?.phase
      ) {
        throw new MarketingGenerationReconciliationLostError();
      }

      if (lock.providerOperation === "legacy_campaign") {
        // The database accepts this migration-only marker only when the exact
        // preserved pre-0097 lock is still visible in this transaction. The
        // transaction-local provenance is deliberately cleared at commit and
        // never stored in the immutable, redacted receipt.
        await tx.execute(sql`
          SELECT
            set_config(
              'reeltor.legacy_marketing_generation_lock_id',
              ${lock.id},
              true
            ),
            set_config(
              'reeltor.legacy_marketing_generation_reference',
              ${input.generationReference},
              true
            )
        `);
      }

      await tx.insert(marketingGenerationReconciliations).values({
        generationReference: input.generationReference,
        userId: input.userId,
        orgId: lock.orgId,
        requestReference: requestReference(lock.requestId),
        workspaceAuthorityEpoch: lock.workspaceAuthorityEpoch,
        workspaceLeaseReference: lock.workspaceLeaseToken
          ? opaqueReference(lock.workspaceLeaseToken)
          : null,
        ambiguousStage: lock.providerStage,
        ambiguousOperation: lock.providerOperation,
        outcome: input.outcome,
        reason,
        actorUserId: input.actor.userId,
        actorEmail: input.actor.email,
      });
      const deleted = await tx
        .delete(marketingGenerationLocks)
        .where(
          and(
            eq(marketingGenerationLocks.id, lock.id),
            eq(marketingGenerationLocks.userId, input.userId),
            isNotNull(marketingGenerationLocks.providerStartedAt),
          ),
        )
        .returning({ id: marketingGenerationLocks.id });
      if (deleted.length !== 1) {
        throw new MarketingGenerationReconciliationLostError();
      }
      if (exactFence) {
        const cleared = await tx
          .update(workspaceMutationFences)
          .set({
            leaseToken: null,
            operationKey: null,
            kind: null,
            phase: null,
            capturedScopeKind: null,
            capturedOrgId: null,
            capturedRole: null,
            leaseExpiresAt: null,
            heartbeatAt: null,
            startedAt: null,
            updatedAt: sql`clock_timestamp()`,
          })
          .where(
            and(
              eq(workspaceMutationFences.userId, input.userId),
              eq(workspaceMutationFences.leaseToken, lock.workspaceLeaseToken!),
              eq(
                workspaceMutationFences.authorityEpoch,
                lock.workspaceAuthorityEpoch!,
              ),
              eq(workspaceMutationFences.phase, "resolution_required"),
            ),
          )
          .returning({ userId: workspaceMutationFences.userId });
        if (cleared.length !== 1) {
          throw new MarketingGenerationReconciliationLostError();
        }
      }
      return { status: "reconciled" as const };
    });
  } catch (error) {
    if (
      error instanceof MarketingGenerationReconciliationConflictError ||
      error instanceof MarketingGenerationReconciliationLostError
    ) {
      throw error;
    }
    // An exact concurrent retry may lose the receipt insert race. Convert only
    // the now-durable identical receipt to the idempotent result.
    const raced = await existingReconciliation(db, input);
    if (raced) {
      if (sameReceipt(raced, input, reason, authorityEpoch)) {
        return { status: "already_reconciled" };
      }
      throw new MarketingGenerationReconciliationConflictError();
    }
    throw error;
  }
}

/** Backward-compatible gallery helper. Prefer listMarketingPostPackagesForAgent. */
export async function listMarketingPostsForAgent(
  userId: string,
): Promise<MarketingPost[]> {
  const scope = await resolveWorkspaceScope(userId);
  return db
    .select()
    .from(marketingPosts)
    .where(actorRecordPredicate(scope, marketingPosts))
    .orderBy(desc(marketingPosts.createdAt));
}

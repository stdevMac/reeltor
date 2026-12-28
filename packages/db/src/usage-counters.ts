import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from './client';
import { orgMembers, organizations, usageCounters } from './schema';

export type UsageCounterExecutor =
  | typeof db
  | Parameters<Parameters<typeof db.transaction>[0]>[0];

export type UsageKind =
  | 'video'
  | 'message'
  | 'touchup'
  | 'post'
  | 'import'
  | 'voice'
  | (string & {});

export interface UsageScope {
  ownerUserId: string;
  orgId?: string | null;
  memberUserId?: string | null;
}

export interface CheckAndIncrementUsageInput extends UsageScope {
  kind: UsageKind;
  periodKey: string;
  delta?: number;
  /** Optional ceiling for this period. Null/undefined = unlimited. */
  cap?: number | null;
}

export interface CheckAndIncrementUsageResult {
  allowed: boolean;
  count: number;
  cap: number | null;
}

export class UsageCapExceededError extends Error {
  readonly code = 'usage_cap_exceeded' as const;

  constructor(
    public readonly kind: string,
    public readonly periodKey: string,
    public readonly used: number,
    public readonly cap: number,
  ) {
    super(`Usage cap exceeded for ${kind} in ${periodKey} (${used}/${cap})`);
    this.name = 'UsageCapExceededError';
  }
}

/** UTC calendar-month period key (`YYYY-MM`). */
export function utcMonthPeriodKey(at: Date = new Date()): string {
  const year = at.getUTCFullYear();
  const month = String(at.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

/** UTC calendar-day period key (`YYYY-MM-DD`). */
export function utcDayPeriodKey(at: Date = new Date()): string {
  return at.toISOString().slice(0, 10);
}

function scopeWhere(scope: UsageScope, kind: string, periodKey: string) {
  const orgId = scope.orgId ?? null;
  const memberUserId = scope.memberUserId ?? null;

  if (orgId && memberUserId) {
    return and(
      eq(usageCounters.orgId, orgId),
      eq(usageCounters.memberUserId, memberUserId),
      eq(usageCounters.kind, kind),
      eq(usageCounters.periodKey, periodKey),
    );
  }
  if (orgId) {
    return and(
      eq(usageCounters.orgId, orgId),
      isNull(usageCounters.memberUserId),
      eq(usageCounters.kind, kind),
      eq(usageCounters.periodKey, periodKey),
    );
  }
  return and(
    eq(usageCounters.ownerUserId, scope.ownerUserId),
    isNull(usageCounters.orgId),
    isNull(usageCounters.memberUserId),
    eq(usageCounters.kind, kind),
    eq(usageCounters.periodKey, periodKey),
  );
}

function conflictTargetSql(orgId: string | null, memberUserId: string | null) {
  if (orgId && memberUserId) {
    return sql`(org_id, member_user_id, kind, period_key) WHERE org_id IS NOT NULL AND member_user_id IS NOT NULL`;
  }
  if (orgId) {
    return sql`(org_id, kind, period_key) WHERE org_id IS NOT NULL AND member_user_id IS NULL`;
  }
  return sql`(owner_user_id, kind, period_key) WHERE org_id IS NULL AND member_user_id IS NULL`;
}

/** Read current usage count for a scope, kind, and period. */
export async function getUsageCount(
  scope: UsageScope,
  kind: UsageKind,
  periodKey: string,
  executor: UsageCounterExecutor = db,
): Promise<number> {
  const [row] = await executor
    .select({ count: usageCounters.count })
    .from(usageCounters)
    .where(scopeWhere(scope, kind, periodKey))
    .limit(1);
  return row?.count ?? 0;
}

/**
 * Atomically check an optional ceiling and increment the usage counter.
 *
 * When `cap` is null/undefined, usage is unlimited: the counter is still
 * incremented for observability and `{ allowed: true, count, cap: null }` is
 * returned. When `cap` is a finite non-negative integer, the counter only
 * increments if `current + delta <= cap` under a single atomic upsert.
 */
export async function checkAndIncrementUsage(
  input: CheckAndIncrementUsageInput,
  executor: UsageCounterExecutor = db,
): Promise<CheckAndIncrementUsageResult> {
  const delta = Math.max(0, Math.trunc(input.delta ?? 1));
  const orgId = input.orgId ?? null;
  const memberUserId = input.memberUserId ?? null;
  const cap =
    input.cap === null || input.cap === undefined
      ? null
      : Math.max(0, Math.trunc(input.cap));

  if (delta === 0) {
    const count = await getUsageCount(input, input.kind, input.periodKey, executor);
    return {
      allowed: cap === null || count <= cap,
      count,
      cap,
    };
  }

  if (cap !== null && delta > cap) {
    const count = await getUsageCount(input, input.kind, input.periodKey, executor);
    return { allowed: false, count, cap };
  }

  const target = conflictTargetSql(orgId, memberUserId);
  const whereGuard =
    cap === null ? sql`` : sql`WHERE usage_counters.count + ${delta} <= ${cap}`;

  const raw = await executor.execute<{ count: number }>(sql`
    INSERT INTO usage_counters (owner_user_id, org_id, member_user_id, kind, period_key, count)
    VALUES (
      ${input.ownerUserId}::uuid,
      ${orgId}::uuid,
      ${memberUserId}::uuid,
      ${input.kind},
      ${input.periodKey},
      ${delta}
    )
    ON CONFLICT ${target}
    DO UPDATE SET
      count = usage_counters.count + ${delta},
      updated_at = now()
    ${whereGuard}
    RETURNING count
  `);

  const rows = Array.isArray(raw)
    ? raw
    : ((raw as unknown as { rows?: Array<{ count: number }> }).rows ?? []);
  const inserted = rows[0];
  if (inserted !== undefined) {
    return { allowed: true, count: Number(inserted.count), cap };
  }

  const current = await getUsageCount(input, input.kind, input.periodKey, executor);
  return { allowed: false, count: current, cap };
}

/** What a manager can cap for an agent. */
export type MemberUsageKind = 'video' | 'message' | 'touchup';

const CAP_COLUMN = {
  video: orgMembers.monthlyVideoCap,
  message: orgMembers.monthlyMessageCap,
  touchup: orgMembers.monthlyTouchupCap,
};

interface MemberUsage {
  userId: string;
  /** Null in a personal workspace, where nothing is counted. */
  orgId: string | null;
  kind: MemberUsageKind;
}

async function memberCap({ userId, orgId, kind }: MemberUsage, executor: UsageCounterExecutor) {
  if (!orgId) return null;
  const [row] = await executor
    .select({ ownerUserId: organizations.ownerUserId, cap: CAP_COLUMN[kind] })
    .from(orgMembers)
    .innerJoin(organizations, eq(organizations.id, orgMembers.orgId))
    .where(
      and(
        eq(orgMembers.orgId, orgId),
        eq(orgMembers.userId, userId),
        eq(orgMembers.status, 'active'),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Counts one use by a team member, unless their cap for the month is used up. */
export async function countMemberUsage(
  usage: MemberUsage,
  executor: UsageCounterExecutor = db,
): Promise<{ allowed: boolean; cap: number | null }> {
  const member = await memberCap(usage, executor);
  if (!member) return { allowed: true, cap: null };
  const { allowed, cap } = await checkAndIncrementUsage(
    {
      ownerUserId: member.ownerUserId,
      orgId: usage.orgId,
      memberUserId: usage.userId,
      kind: usage.kind,
      periodKey: utcMonthPeriodKey(),
      cap: member.cap,
    },
    executor,
  );
  return { allowed, cap };
}

/** Whether the member has nothing left this month. Counts nothing. */
export async function memberCapReached(usage: MemberUsage): Promise<boolean> {
  const member = await memberCap(usage, db);
  if (!member || member.cap === null) return false;
  const used = await getUsageCount(
    { ownerUserId: member.ownerUserId, orgId: usage.orgId, memberUserId: usage.userId },
    usage.kind,
    utcMonthPeriodKey(),
  );
  return used >= member.cap;
}

/** Gives one use back, in the month it was counted. */
export async function returnMemberUsage(
  usage: MemberUsage,
  countedAt: Date = new Date(),
  executor: UsageCounterExecutor = db,
): Promise<void> {
  if (!usage.orgId) return;
  await executor
    .update(usageCounters)
    .set({ count: sql`GREATEST(${usageCounters.count} - 1, 0)`, updatedAt: new Date() })
    .where(
      and(
        eq(usageCounters.orgId, usage.orgId),
        eq(usageCounters.memberUserId, usage.userId),
        eq(usageCounters.kind, usage.kind),
        eq(usageCounters.periodKey, utcMonthPeriodKey(countedAt)),
      ),
    );
}

/** Reset (delete) the counter for a scope, kind, and period. */
export async function resetUsagePeriod(
  scope: UsageScope,
  kind: UsageKind,
  periodKey: string,
  executor: UsageCounterExecutor = db,
): Promise<void> {
  await executor
    .delete(usageCounters)
    .where(scopeWhere(scope, kind, periodKey));
}

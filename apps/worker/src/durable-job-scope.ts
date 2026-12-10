import { and, eq, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { organizations } from '@reeltor/db';

export interface DurableJobScope {
  userId: string;
  orgId: string | null;
}

export interface DurableScopedRow {
  userId: string;
  orgId: string | null;
}

/**
 * Canonicalize the one workspace identity change that preserves ownership:
 * an owner's Personal root moving into the Team they just created. A claimed
 * BullMQ payload is an in-memory snapshot, so updating the outbox JSON during
 * Team creation cannot rewrite it. The worker therefore reconciles against
 * the authoritative root and the Team owner before doing any side effect.
 *
 * Team-to-Team changes and Personal jobs for another user's Team fail closed.
 */
export function reconcileDurableJobScope(
  row: DurableScopedRow,
  job: DurableJobScope,
  teamOwnerUserId: string | null,
): DurableJobScope | null {
  if (durableJobScopeMatches(row, job)) return job;
  if (
    job.orgId === null &&
    row.orgId !== null &&
    row.userId === job.userId &&
    teamOwnerUserId === job.userId
  ) {
    return { userId: job.userId, orgId: row.orgId };
  }
  return null;
}

interface DurableScopedTable {
  userId: AnyPgColumn;
  orgId: AnyPgColumn;
}

/**
 * Team ownership is the immutable organization, not the enqueue-time
 * assignee. Personal rows have no organization, so their user remains part of
 * the immutable identity.
 */
export function durableJobScopeMatches(
  row: DurableScopedRow,
  job: DurableJobScope,
): boolean {
  return job.orgId === null
    ? row.orgId === null && row.userId === job.userId
    : row.orgId === job.orgId;
}

/** SQL equivalent of durableJobScopeMatches for final fenced writes. */
export function durableJobScopePredicate(
  table: DurableScopedTable,
  job: DurableJobScope,
): SQL {
  return job.orgId === null
    ? and(eq(table.userId, job.userId), isNull(table.orgId))!
    : eq(table.orgId, job.orgId);
}

/**
 * Final-write fence for provider jobs that may outlive Team creation. The
 * queued Personal identity remains valid only if the root is still Personal
 * or has moved into a Team owned by that same user. This SQL predicate is
 * evaluated at every write, so a transition during an external API call does
 * not turn a successful provider result into a zero-row silent success.
 */
export function durableJobScopePredicateWithOwnerTransition(
  table: DurableScopedTable,
  job: DurableJobScope,
): SQL {
  if (job.orgId !== null) return eq(table.orgId, job.orgId);
  return or(
    and(eq(table.userId, job.userId), isNull(table.orgId)),
    and(
      eq(table.userId, job.userId),
      sql`EXISTS (
        SELECT 1
        FROM ${organizations}
        WHERE ${organizations.id} = ${table.orgId}
          AND ${organizations.ownerUserId} = ${job.userId}
      )`,
    ),
  )!;
}

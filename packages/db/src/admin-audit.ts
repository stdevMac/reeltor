import { and, desc, eq } from 'drizzle-orm';
import { db } from './client';
import { adminAuditLog, type AdminAuditLog } from './schema';

/** A Drizzle transaction handle — accepted so a money/billing mutation and its
 *  audit row can be written in ONE transaction (L9/L12). Falls back to `db`. */
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface AdminActionInput {
  actorUserId: string | null;
  actorEmail: string;
  action: string; // e.g. 'credits.grant', 'sub.comp', 'sub.cancel', 'account.delete'
  targetType: string; // e.g. 'user', 'subscription', 'video'
  targetId?: string | null;
  metadata?: Record<string, unknown> | null;
  /**
   * L9/L12: an OUTER transaction to write the audit row on, so the audit row
   * commits/rolls back ATOMICALLY with the money/billing mutation it documents.
   * When omitted, writes on the global `db` exactly as before.
   */
  tx?: Tx;
}

/** Append one audit row. When `tx` is supplied the row commits with the caller's
 *  transaction (atomic with the action it records — L9/L12). Otherwise it writes
 *  on the global db; the insert is awaited so a successful action is recorded. */
export async function recordAdminAction(input: AdminActionInput): Promise<void> {
  const executor = input.tx ?? db;
  await executor.insert(adminAuditLog).values({
    actorUserId: input.actorUserId,
    actorEmail: input.actorEmail,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId ?? null,
    metadata: input.metadata ?? null,
  });
}

export interface AuditLogQuery {
  /** Filter to actions taken against one target (e.g. a user id). */
  targetId?: string;
  /** Filter to one actor (by user id). */
  actorUserId?: string;
  /** Filter to one action name, e.g. credits.adjust. */
  action?: string;
  /** Page size (default 100). */
  limit?: number;
  /** Offset for pagination (default 0). */
  offset?: number;
}

/**
 * L11: read path for the admin audit log so the audit trail is reviewable
 * in-app (previously the table was write-only — the audit-integrity invariant
 * could not be verified without raw psql). Most-recent first, paginated,
 * optionally filtered by target or actor.
 */
export async function queryAuditLog(
  query: AuditLogQuery = {},
): Promise<AdminAuditLog[]> {
  const limit = Math.min(Math.max(query.limit ?? 100, 1), 500);
  const offset = Math.max(query.offset ?? 0, 0);
  const conditions = [];
  if (query.targetId) conditions.push(eq(adminAuditLog.targetId, query.targetId));
  if (query.actorUserId) {
    conditions.push(eq(adminAuditLog.actorUserId, query.actorUserId));
  }
  if (query.action) conditions.push(eq(adminAuditLog.action, query.action));
  let q = db.select().from(adminAuditLog).$dynamic();
  if (conditions.length > 0) q = q.where(and(...conditions));
  return q.orderBy(desc(adminAuditLog.createdAt)).limit(limit).offset(offset);
}

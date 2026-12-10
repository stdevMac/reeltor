import { sql } from "drizzle-orm";
import { db } from "./client";

export type TeamAssignmentExecutor =
  | typeof db
  | Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Roles that can operate assigned Team inventory. Viewers are read-only. */
export function canOwnTeamWork(role: string): boolean {
  return role === "manager" || role === "agent";
}

/**
 * Complete Team-assignment root inventory. Keep aligned with migration 0080's
 * membership fence and reassignAllFromAgentInTransaction.
 */
export async function hasAssignedTeamWork(
  executor: TeamAssignmentExecutor,
  orgId: string,
  userId: string,
): Promise<boolean> {
  const rows = await executor.execute<{ hasWork: boolean }>(sql`
    SELECT (
      EXISTS (SELECT 1 FROM listings WHERE org_id = ${orgId}::uuid AND user_id = ${userId}::uuid)
      OR EXISTS (SELECT 1 FROM conversations WHERE org_id = ${orgId}::uuid AND user_id = ${userId}::uuid)
      OR EXISTS (SELECT 1 FROM leads WHERE org_id = ${orgId}::uuid AND user_id = ${userId}::uuid)
      OR EXISTS (SELECT 1 FROM videos WHERE org_id = ${orgId}::uuid AND user_id = ${userId}::uuid)
      OR EXISTS (SELECT 1 FROM listing_imports WHERE org_id = ${orgId}::uuid AND user_id = ${userId}::uuid)
      OR EXISTS (SELECT 1 FROM viewings WHERE org_id = ${orgId}::uuid AND user_id = ${userId}::uuid)
      OR EXISTS (SELECT 1 FROM marketing_posts WHERE org_id = ${orgId}::uuid AND user_id = ${userId}::uuid)
      OR EXISTS (SELECT 1 FROM marketing_events WHERE org_id = ${orgId}::uuid AND user_id = ${userId}::uuid)
      OR EXISTS (SELECT 1 FROM marketing_brand_memory WHERE org_id = ${orgId}::uuid AND user_id = ${userId}::uuid)
      OR EXISTS (SELECT 1 FROM marketing_generation_locks WHERE org_id = ${orgId}::uuid AND user_id = ${userId}::uuid)
    ) AS "hasWork"
  `);
  return rows[0]?.hasWork === true;
}

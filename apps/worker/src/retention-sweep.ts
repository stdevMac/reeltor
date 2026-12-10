/**
 * Retention enforcement sweep.
 *
 * Deletes (or reports, in dry-run) closed assistant escalations past the
 * configured retention window (default 90 days).
 */
import { and, eq, inArray, lt } from 'drizzle-orm';
import { assistantEscalations, db } from '@reeltor/db';

export const RETENTION_BATCH_SIZE = 500;
export const CLOSED_ESCALATIONS_RETENTION_DAYS = 90;

export interface RetentionCategoryCounts {
  closedEscalations: number;
}

export interface RetentionSweepResult {
  dryRun: boolean;
  cutoffs: {
    closedEscalations: string;
  };
  candidates: RetentionCategoryCounts;
  deleted: RetentionCategoryCounts;
  durationMs: number;
}

export interface RetentionSweepDeps {
  now(): Date;
  dryRun: boolean;
  batchSize: number;
  findExpiredClosedEscalationIds(cutoff: Date, limit: number): Promise<string[]>;
  deleteEscalations(ids: string[]): Promise<number>;
}

export function isRetentionDryRun(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): boolean {
  const raw = env.RETENTION_DRY_RUN;
  if (raw === undefined || raw === '') return true;
  const normalized = raw.trim().toLowerCase();
  return !(normalized === 'false' || normalized === '0' || normalized === 'no');
}

export function buildDefaultRetentionDeps(opts?: {
  dryRun?: boolean;
  batchSize?: number;
  now?: () => Date;
}): RetentionSweepDeps {
  return {
    now: opts?.now ?? (() => new Date()),
    dryRun: opts?.dryRun ?? isRetentionDryRun(),
    batchSize: opts?.batchSize ?? RETENTION_BATCH_SIZE,
    async findExpiredClosedEscalationIds(cutoff, limit) {
      const rows = await db
        .select({ id: assistantEscalations.id })
        .from(assistantEscalations)
        .where(
          and(
            eq(assistantEscalations.status, 'closed'),
            lt(assistantEscalations.updatedAt, cutoff),
          ),
        )
        .limit(limit);
      return rows.map((r) => r.id);
    },
    async deleteEscalations(ids) {
      if (ids.length === 0) return 0;
      const deleted = await db
        .delete(assistantEscalations)
        .where(inArray(assistantEscalations.id, ids))
        .returning({ id: assistantEscalations.id });
      return deleted.length;
    },
  };
}

export async function runRetentionSweep(
  deps: RetentionSweepDeps,
): Promise<RetentionSweepResult> {
  const started = Date.now();
  const now = deps.now();
  const closedEscalationsCutoff = new Date(
    now.getTime() - CLOSED_ESCALATIONS_RETENTION_DAYS * 86_400_000,
  );

  const escalationIds = await deps.findExpiredClosedEscalationIds(
    closedEscalationsCutoff,
    deps.batchSize,
  );

  const candidates: RetentionCategoryCounts = {
    closedEscalations: escalationIds.length,
  };
  const deleted: RetentionCategoryCounts = {
    closedEscalations: deps.dryRun
      ? 0
      : await deps.deleteEscalations(escalationIds),
  };

  const result: RetentionSweepResult = {
    dryRun: deps.dryRun,
    cutoffs: {
      closedEscalations: closedEscalationsCutoff.toISOString(),
    },
    candidates,
    deleted,
    durationMs: Date.now() - started,
  };

  console.log(
    `[retention-sweep] dryRun=${result.dryRun} candidates=${JSON.stringify(result.candidates)} deleted=${JSON.stringify(result.deleted)} cutoffs=${JSON.stringify(result.cutoffs)} durationMs=${result.durationMs}`,
  );

  return result;
}

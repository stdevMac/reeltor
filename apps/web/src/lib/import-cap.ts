import {
  countWorkspaceImportsInCycle,
  cycleStartFrom,
  importCapWorkspaceFromScope,
  resolveImportCycleStart,
  resolveWorkspaceScope,
} from '@reeltor/db';
import { env } from '@/env';

export { cycleStartFrom };

export type ImportCapDecision =
  | { allowed: true; cap: number | null; used: number }
  | { allowed: false; cap: number; used: number };

/**
 * Pure decision: self-hosted instances are unlimited unless MAX_IMPORTS_PER_MONTH
 * is configured in env (or an explicit positive cap is passed).
 */
export function importCapDecision(
  used: number,
  cap: number | null = env.MAX_IMPORTS_PER_MONTH ?? null,
): ImportCapDecision {
  if (cap === null) {
    return { allowed: true, cap: null, used };
  }
  return used < cap
    ? { allowed: true, cap, used }
    : { allowed: false, cap, used };
}

export async function importsUsedThisCycle(
  userId: string,
  cycleStart: Date,
): Promise<number> {
  const workspace = importCapWorkspaceFromScope(
    await resolveWorkspaceScope(userId),
  );
  return countWorkspaceImportsInCycle(workspace, cycleStart);
}

export async function importCapState(
  userId: string,
): Promise<ImportCapDecision> {
  const workspace = importCapWorkspaceFromScope(
    await resolveWorkspaceScope(userId),
  );
  const cycleStart = await resolveImportCycleStart(workspace);
  const used = await countWorkspaceImportsInCycle(workspace, cycleStart);
  return importCapDecision(used, env.MAX_IMPORTS_PER_MONTH ?? null);
}

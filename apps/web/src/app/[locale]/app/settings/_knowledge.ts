// Helper module for the KB tab. Deliberately NOT a 'use server' file: it is
// kept separate from _actions.ts so non-async exports don't violate Next.js's
// rule that every export of a 'use server' module is async, and so the
// settings PAGE can import the same allowance math the action enforces
// WITHOUT that read becoming a client-callable server action.

import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  agentProfile,
  db,
  lockWorkspaceTransition,
  orgMembers,
  resolveMemberUserIds,
  resolveWorkspaceScope,
  type WorkspaceScope,
} from '@reeltor/db';

export class KnowledgeTooManyError extends Error {}

/**
 * Advisory-lock namespace, ASCII "KCAP" — the knowledge-pool sibling of
 * listing-cap's "LCAP" (0x4c434150, lib/listing-cap.ts). Deliberately distinct
 * from the workspace-transition (72101), credit-ledger and listing-cap
 * namespaces so a knowledge settlement never blocks (or is blocked by) a
 * money-path or inventory lock. Exported so a test can take the same lock and
 * prove the write really serializes on it.
 */
export const KNOWLEDGE_CAP_LOCK_NAMESPACE = 0x4b434150;

type KnowledgeExecutor =
  | typeof db
  | Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * How many knowledge entries one member may post, and the numbers behind it
 * so the page can explain the cap instead of showing a ceiling the action
 * won't honour.
 */
export interface KnowledgeAllowance {
  /** The plan's ceiling for the WHOLE workspace (Solo 10 / Pro 50). */
  workspaceCap: number;
  /** Entries every OTHER active member of the workspace already has saved. */
  othersUsed: number;
  /** Entries this member currently has saved. */
  ownUsed: number;
  /** Pool left for this member after teammates: max(cap - othersUsed, 0). */
  headroom: number;
  /** What a save may contain: max(headroom, ownUsed). See below. */
  maxEntries: number;
  /** True when at least one other active member shares this pool. */
  shared: boolean;
}

/**
 * The no-growth floor.
 *
 * The settings form always re-posts the member's ENTIRE saved list, so capping
 * a save at bare headroom hard-locks anyone whose own rows already exceed it:
 * a teammate claims the last of the shared pool (or the subscription lapses to
 * the Solo cap) and from then on every save — persona, palette, timezone,
 * anything — dies on KnowledgeTooManyError before it reaches the upsert.
 *
 * PRICING.md §Team: "A workspace already over cap after a downgrade keeps its
 * existing rows editable — nothing pre-existing is silently demoted — but no
 * new row is admitted until usage drops back under the cap." Flooring the
 * per-member max at what that member already has saved is exactly that: they
 * can keep, edit, reorder, or shrink what they have, and the workspace cap
 * still bounds every net addition.
 */
export function knowledgeAllowanceFrom(input: {
  workspaceCap: number;
  othersUsed: number;
  ownUsed: number;
  shared: boolean;
}): KnowledgeAllowance {
  const headroom = Math.max(0, input.workspaceCap - input.othersUsed);
  return {
    workspaceCap: input.workspaceCap,
    othersUsed: input.othersUsed,
    ownUsed: input.ownUsed,
    headroom,
    maxEntries: Math.max(headroom, input.ownUsed),
    shared: input.shared,
  };
}

/**
 * One round trip over the member set gives both halves of the pool — this
 * member's own saved count and the teammates' consumption — because
 * agent_profile.user_id is unique, so each member contributes at most one row.
 *
 * Takes an executor so the SAME count runs against `db` for the advisory
 * pre-read and against the transaction inside settleAgentKnowledge. The two
 * must never drift: the pre-read is what the form is validated against, the
 * in-transaction one is what actually decides.
 */
async function readKnowledgeUsage(
  executor: KnowledgeExecutor,
  userId: string,
  memberIds: string[],
): Promise<{ ownUsed: number; othersUsed: number }> {
  const rows = await executor
    .select({
      userId: agentProfile.userId,
      agentKnowledge: agentProfile.agentKnowledge,
    })
    .from(agentProfile)
    .where(inArray(agentProfile.userId, memberIds));

  let ownUsed = 0;
  let othersUsed = 0;
  for (const row of rows) {
    const count = row.agentKnowledge?.length ?? 0;
    if (row.userId === userId) ownUsed = count;
    else othersUsed += count;
  }
  return { ownUsed, othersUsed };
}

/**
 * Resolve this member's knowledge allowance against the workspace pool.
 *
 * Knowledge entries are workspace-scoped for Team (PRICING.md), the same
 * shared-pool shape as memberCapRemaining in packages/db/src/credits.ts: one
 * plan-sized ceiling across every ACTIVE member, never one per seat.
 *
 * Solo (no active org) resolves to just the actor, so the query narrows to one
 * indexed lookup. It is NOT skipped: the actor's own count is what keeps a
 * lapsed Pro (50 saved entries, now floored to the Solo cap of 10) able to
 * edit their settings at all.
 *
 * ADVISORY ONLY. This reads a snapshot taken before the write, so it cannot be
 * the authority under concurrency — two teammates saving at once both read the
 * same headroom and would both commit past the pool. It exists to render an
 * honest counter on the page and to reject an over-cap paste before any work
 * happens; settleAgentKnowledge is what actually decides.
 */
export async function resolveKnowledgeAllowance(
  userId: string,
  workspaceCap: number,
): Promise<KnowledgeAllowance> {
  const memberIds = await resolveMemberUserIds(userId);
  const { ownUsed, othersUsed } = await readKnowledgeUsage(
    db,
    userId,
    memberIds,
  );

  return knowledgeAllowanceFrom({
    workspaceCap,
    othersUsed,
    ownUsed,
    shared: memberIds.length > 1,
  });
}

/** The workspace the knowledge pool (and its lock) belongs to: the org, so
 *  concurrent members serialize on the shared allowance, or the user when
 *  personal. Mirrors workspaceLockSubject in lib/listing-cap.ts. */
function knowledgeLockSubject(scope: WorkspaceScope): string {
  return scope.kind === 'personal' ? scope.userId : scope.orgId;
}

/**
 * The members whose agent_profile rows draw on this workspace's pool, read
 * through the caller's executor so the count runs on the transaction's
 * snapshot. Same set as resolveMemberUserIds (packages/db/src/org.ts) — ACTIVE
 * members of the selected org, or just the actor when Personal — but that
 * helper is bound to `db` and would read outside the transaction.
 *
 * The actor is unioned in defensively: scope resolution already proves an
 * active membership, and counting one member too many can only make the gate
 * stricter, never leak pool to a seat that should not have it.
 */
async function workspaceKnowledgeMemberIds(
  executor: KnowledgeExecutor,
  scope: WorkspaceScope,
): Promise<string[]> {
  if (scope.kind === 'personal') return [scope.userId];
  const rows = await executor
    .select({ userId: orgMembers.userId })
    .from(orgMembers)
    .where(
      and(eq(orgMembers.orgId, scope.orgId), eq(orgMembers.status, 'active')),
    );
  const ids = rows.map((r) => r.userId);
  return ids.includes(scope.actorUserId) ? ids : [...ids, scope.actorUserId];
}

/**
 * Authoritative, atomic knowledge-pool settlement — the ONLY writer of
 * agent_profile.agent_knowledge on the settings path.
 *
 * A read-then-write cap check cannot hold: N teammates who each read "5 of the
 * 50 pool left" all pass validation and all commit, and the workspace ends up
 * past the ceiling PRICING.md promises. Here the count and the write happen in
 * ONE transaction under an advisory lock keyed on the WORKSPACE (org id in a
 * Team, user id when Personal), exactly the shape settleActiveListingSlot uses
 * for the listing cap. Every concurrent member serializes on that lock and
 * counts only rows already committed, so the pool arithmetic is sound no
 * matter how the saves interleave.
 *
 * The no-growth floor is re-applied against the IN-TRANSACTION counts, not the
 * caller's snapshot: a member may always re-post the list they already have
 * saved (so no save of any other setting can be hard-locked by a teammate
 * claiming the pool, or by a downgrade), while every net addition still has to
 * fit the workspace cap.
 *
 * Runs AFTER the profile upsert so the row is guaranteed to exist — the same
 * "settle once the row exists" ordering as the listing cap. Rejection throws
 * KnowledgeTooManyError and rolls back, leaving the previously-saved entries
 * untouched; the non-knowledge columns the upsert already wrote stay saved.
 */
export async function settleAgentKnowledge(input: {
  userId: string;
  workspaceCap: number;
  entries: string[];
}): Promise<KnowledgeAllowance> {
  return db.transaction(async (tx) => {
    // Global money-path order: workspace transition -> resolved scope -> rows.
    await lockWorkspaceTransition(tx, input.userId);
    const scope = await resolveWorkspaceScope(input.userId, tx);
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(${KNOWLEDGE_CAP_LOCK_NAMESPACE}, hashtext(${knowledgeLockSubject(scope)}))`,
    );

    const memberIds = await workspaceKnowledgeMemberIds(tx, scope);
    const { ownUsed, othersUsed } = await readKnowledgeUsage(
      tx,
      input.userId,
      memberIds,
    );
    const allowance = knowledgeAllowanceFrom({
      workspaceCap: input.workspaceCap,
      othersUsed,
      ownUsed,
      shared: memberIds.length > 1,
    });
    if (input.entries.length > allowance.maxEntries) {
      throw new KnowledgeTooManyError(String(allowance.maxEntries));
    }

    await tx
      .update(agentProfile)
      .set({ agentKnowledge: input.entries, updatedAt: new Date() })
      .where(eq(agentProfile.userId, input.userId));
    return allowance;
  });
}

// The KB tab posts one fact per line in a single textarea. Parse defensively:
// trim, drop blanks, cap each fact's length, dedupe case-insensitively, and
// enforce `maxEntries` (the resolved allowance above, NOT the raw plan cap).
// Returns [] when empty so the action always passes a concrete value (clears
// the column on save).
//
// This is the PRE-FLIGHT check — it runs on the pre-write snapshot so an
// over-cap paste is refused before any work happens and the agent gets the
// same message they always got. It is not the authority: settleAgentKnowledge
// re-checks the identical rule under the workspace lock, which is what closes
// the two-teammates-at-once race.
export function parseAgentKnowledgeForm(
  formData: FormData,
  maxEntries: number,
): string[] {
  const raw = String(formData.get('agentKnowledge') ?? '');
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim().slice(0, 280);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  if (out.length > maxEntries) throw new KnowledgeTooManyError(String(maxEntries));
  return out;
}

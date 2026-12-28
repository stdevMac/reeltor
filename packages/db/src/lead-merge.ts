import { eq, inArray, sql } from 'drizzle-orm';
import { withBudgetOf } from './budget-fields';
import { db } from './client';
import { recordLeadEvent } from './lead-events';
import { furtherStage } from './lead-stage';
import { gatherBuyer } from './reassign';
import { leadEvents, leads, matchScores, type Lead, type LeadPreferences } from './schema';
import { lockBuyers } from './workspace-scope';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Deep-merge lead preferences with `winner` overwriting scalars and array
 * unions keeping both sides. Kept local so @reeltor/db does not depend on
 * @reeltor/conversation.
 */
function mergeLeadPreferences(
  base: LeadPreferences,
  winner: LeadPreferences,
): LeadPreferences {
  const out: LeadPreferences = { ...base };
  // Two leads in one: the chat that made either may no longer renumber it.
  delete out.originConversationId;
  const scalarKeys = [
    'budgetMinUsd',
    'budgetMaxUsd',
    'budgetCurrency',
    'budgetNativeMin',
    'budgetNativeMax',
    'beds',
    'baths',
    'timeline',
    'financing',
    'notes',
    'name',
    'source',
    'phone',
  ] as const;
  for (const key of scalarKeys) {
    const v = winner[key];
    if (v !== undefined && v !== null) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (out as any)[key] = v;
    }
  }
  // The agent typed these by hand, so a merge keeps both.
  const agentNotes = [winner.agentNotes, base.agentNotes].filter(
    (note, i, all) => note?.trim() && all.indexOf(note) === i,
  );
  if (agentNotes.length > 0) out.agentNotes = agentNotes.join('\n');
  for (const key of ['neighborhoods', 'languages'] as const) {
    const win = winner[key];
    if (win && win.length > 0) {
      const union = [...(base[key] ?? [])];
      for (const item of win) if (!union.includes(item)) union.push(item);
      out[key] = union;
    }
  }
  if (winner.rentalQualification) {
    out.rentalQualification = {
      ...(base.rentalQualification ?? {}),
      ...winner.rentalQualification,
    };
  }
  // So does what else they corrected, against what the AI read in the other.
  const setFields = new Set([...(base.agentSetFields ?? []), ...(winner.agentSetFields ?? [])]);
  if (setFields.size > 0) out.agentSetFields = [...setFields];
  for (const field of setFields) {
    const side = [winner, base].find((s) => s.agentSetFields?.includes(field))!;
    if (field in side) Object.assign(out, { [field]: side[field as keyof LeadPreferences] });
  }
  // Amounts the agent corrected stand, also against the other lead's.
  const agentSet = [winner, base].find((side) => side.budgetSetByAgent);
  return agentSet ? withBudgetOf(out, agentSet) : out;
}

/**
 * The lead that now stands for `lead`. A merged lead keeps its buyer address, so
 * a lookup by address can land on a row that no page shows any more.
 */
export async function followMergedLead(
  tx: Pick<typeof db, 'select'>,
  lead: Lead,
): Promise<Lead> {
  let current = lead;
  while (current.mergedIntoLeadId) {
    const [next] = await tx
      .select()
      .from(leads)
      .where(eq(leads.id, current.mergedIntoLeadId))
      .limit(1);
    if (!next) break;
    current = next;
  }
  return current;
}

/**
 * Transactional, non-destructive lead merge. The loser becomes a tombstone
 * pointing at the survivor. Preferences are deep-merged with the survivor
 * winning on conflict. Match scores and timeline events move to the survivor.
 */
export async function mergeLeads(input: {
  survivorId: string;
  mergedId: string;
  actorUserId: string;
  /** Nest inside an outer transaction (e.g. conversation merge). */
  executor?: Tx;
}): Promise<void> {
  if (input.survivorId === input.mergedId) {
    throw new Error('cannot_merge_self');
  }

  const run = async (tx: Tx): Promise<void> => {
    const [owner] = await tx
      .select({ orgId: leads.orgId, userId: leads.userId })
      .from(leads)
      .where(eq(leads.id, input.survivorId));
    if (!owner) throw new Error('lead_not_found');
    await lockBuyers(tx, owner);
    const rows = await tx
      .select()
      .from(leads)
      .where(inArray(leads.id, [input.survivorId, input.mergedId]))
      .orderBy(leads.id)
      .for('no key update');

    const survivor = rows.find((r) => r.id === input.survivorId);
    const merged = rows.find((r) => r.id === input.mergedId);
    if (!survivor || !merged) throw new Error('lead_not_found');
    if (merged.mergedIntoLeadId) throw new Error('already_merged');
    if (survivor.mergedIntoLeadId) throw new Error('survivor_is_tombstone');

    // Same workspace: both personal (same user, null org) or same org.
    const samePersonal =
      survivor.orgId === null &&
      merged.orgId === null &&
      survivor.userId === merged.userId;
    const sameOrg =
      survivor.orgId !== null &&
      survivor.orgId === merged.orgId;
    if (!samePersonal && !sameOrg) {
      throw new Error('cross_workspace_merge');
    }

    // Survivor wins on conflict: apply survivor prefs on top of merged.
    const prefs = mergeLeadPreferences(
      (merged.preferences ?? {}) as LeadPreferences,
      (survivor.preferences ?? {}) as LeadPreferences,
    );

    const earliestCreated =
      survivor.createdAt <= merged.createdAt
        ? survivor.createdAt
        : merged.createdAt;
    const latestMessage = (() => {
      const a = survivor.lastMessageAt?.getTime() ?? 0;
      const b = merged.lastMessageAt?.getTime() ?? 0;
      if (a === 0 && b === 0) return survivor.lastMessageAt;
      return a >= b ? survivor.lastMessageAt : merged.lastMessageAt;
    })();

    // Move events to the survivor.
    await tx
      .update(leadEvents)
      .set({ leadId: input.survivorId })
      .where(eq(leadEvents.leadId, input.mergedId));

    // Move match scores; drop collisions on (listing_id, lead_id).
    await tx.execute(sql`
      UPDATE match_scores AS ms
      SET lead_id = ${input.survivorId}::uuid
      WHERE ms.lead_id = ${input.mergedId}::uuid
        AND NOT EXISTS (
          SELECT 1 FROM match_scores existing
          WHERE existing.lead_id = ${input.survivorId}::uuid
            AND existing.listing_id = ms.listing_id
        )
    `);
    // Drop remaining loser scores that collided.
    await tx
      .delete(matchScores)
      .where(eq(matchScores.leadId, input.mergedId));

    const now = new Date();
    // The buyer is active if either lead was, and stands where the further one does.
    const wake =
      Boolean(survivor.dormantAt || survivor.dormantWarnedAt) &&
      !merged.dormantAt &&
      !merged.dormantWarnedAt;
    const stage = furtherStage(survivor.stage, merged.stage);
    await tx
      .update(leads)
      .set({
        preferences: prefs,
        ...(wake ? { dormantAt: null, dormantWarnedAt: null } : {}),
        ...(stage !== survivor.stage
          ? { stage, stageChangedAt: merged.stageChangedAt ?? now }
          : {}),
        conversationId: survivor.conversationId ?? merged.conversationId,
        state:
          survivor.state === 'qualified' || merged.state === 'qualified'
            ? 'qualified'
            : survivor.state,
        createdAt: earliestCreated,
        lastMessageAt: latestMessage,
        lastUpdatedAt: now,
      })
      .where(eq(leads.id, input.survivorId));

    await tx
      .update(leads)
      .set({
        mergedIntoLeadId: input.survivorId,
        mergedAt: now,
        lastUpdatedAt: now,
      })
      .where(eq(leads.id, input.mergedId));

    if (survivor.orgId && survivor.userId !== merged.userId) {
      await gatherBuyer(tx, {
        orgId: survivor.orgId,
        leadId: input.survivorId,
        toUserId: survivor.userId,
      });
    }

    await recordLeadEvent({
      leadId: input.survivorId,
      kind: 'merge',
      actorUserId: input.actorUserId,
      source: 'agent',
      body: 'Merged a duplicate lead into this one.',
      data: { mergedId: input.mergedId, role: 'survivor' },
      executor: tx,
    });
    if (wake) {
      await recordLeadEvent({
        leadId: input.survivorId,
        kind: 'woken',
        source: 'system',
        body: 'merge',
        data: { reason: 'merge' },
        executor: tx,
      });
    }
    if (stage !== survivor.stage) {
      await recordLeadEvent({
        leadId: input.survivorId,
        kind: 'stage_change',
        actorUserId: input.actorUserId,
        source: 'system',
        body: 'Taken over from the merged lead.',
        data: { from: survivor.stage, to: stage },
        executor: tx,
      });
    }
    await recordLeadEvent({
      leadId: input.mergedId,
      kind: 'merge',
      actorUserId: input.actorUserId,
      source: 'agent',
      body: 'This lead was merged into another.',
      data: { survivorId: input.survivorId, role: 'merged' },
      executor: tx,
    });
  };

  if (input.executor) {
    await run(input.executor);
    return;
  }
  await db.transaction(run);
}

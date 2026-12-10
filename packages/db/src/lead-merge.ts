import { eq, inArray, sql } from 'drizzle-orm';
import { db } from './client';
import { recordLeadEvent } from './lead-events';
import { leadEvents, leads, matchScores, type LeadPreferences } from './schema';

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
    'agentNotes',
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
  return out;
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
    const rows = await tx
      .select()
      .from(leads)
      .where(inArray(leads.id, [input.survivorId, input.mergedId]))
      .for('update');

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
    await tx
      .update(leads)
      .set({
        preferences: prefs,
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

    await recordLeadEvent({
      leadId: input.survivorId,
      kind: 'merge',
      actorUserId: input.actorUserId,
      source: 'agent',
      body: 'Merged a duplicate lead into this one.',
      data: { mergedId: input.mergedId, role: 'survivor' },
      executor: tx,
    });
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

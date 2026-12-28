import { eq } from 'drizzle-orm';
import { db } from './client';
import { recordLeadEvent } from './lead-events';
import { leads } from './schema';

/**
 * Pipeline order. Automatic movers may only go FORWARD along this list, and
 * never out of a terminal stage: an agency that marked a buyer lost must not
 * find the AI quietly reopening them. Humans may move anywhere.
 */
export const LEAD_STAGES = [
  'new',
  'contacted',
  'viewing_scheduled',
  'offer',
  'reserved',
  'closed',
  'lost',
] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];

const TERMINAL: ReadonlySet<LeadStage> = new Set<LeadStage>(['closed', 'lost']);

function rank(stage: LeadStage): number {
  return LEAD_STAGES.indexOf(stage);
}

/** The stage two merged leads share: the further open one, unless `kept` is closed or lost. */
export function furtherStage(kept: LeadStage, other: LeadStage): LeadStage {
  if (TERMINAL.has(kept) || TERMINAL.has(other)) return kept;
  return rank(other) > rank(kept) ? other : kept;
}

/**
 * Automatic (AI / sweep) stage move. Returns whether the lead actually moved.
 * A move ALWAYS writes a one-sentence justification to the timeline: a stage
 * that changes with no explanation is indistinguishable from a bug.
 */
export async function advanceLeadStage(input: {
  leadId: string;
  toStage: LeadStage;
  reason: string;
  source: 'ai' | 'system';
}): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [lead] = await tx
      .select({ stage: leads.stage })
      .from(leads)
      .where(eq(leads.id, input.leadId))
      .for('update');
    if (!lead) return false;
    const from = lead.stage as LeadStage;
    if (TERMINAL.has(from)) return false;
    if (rank(input.toStage) <= rank(from)) return false;

    await tx
      .update(leads)
      .set({ stage: input.toStage, stageChangedAt: new Date() })
      .where(eq(leads.id, input.leadId));
    await recordLeadEvent({
      leadId: input.leadId,
      kind: 'stage_change',
      source: input.source,
      body: input.reason,
      data: { from, to: input.toStage },
      executor: tx,
    });
    return true;
  });
}

/** Human stage move: any direction, still always explained on the timeline. */
export async function setLeadStage(input: {
  leadId: string;
  toStage: LeadStage;
  reason: string;
  actorUserId: string;
}): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [lead] = await tx
      .select({ stage: leads.stage })
      .from(leads)
      .where(eq(leads.id, input.leadId))
      .for('update');
    if (!lead) return false;
    const from = lead.stage as LeadStage;
    if (from === input.toStage) return false;

    await tx
      .update(leads)
      .set({ stage: input.toStage, stageChangedAt: new Date() })
      .where(eq(leads.id, input.leadId));
    await recordLeadEvent({
      leadId: input.leadId,
      kind: 'stage_change',
      actorUserId: input.actorUserId,
      source: 'agent',
      body: input.reason,
      data: { from, to: input.toStage },
      executor: tx,
    });
    return true;
  });
}

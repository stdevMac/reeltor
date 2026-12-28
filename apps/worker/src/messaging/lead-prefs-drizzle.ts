/**
 * ESC-4 completion: the escalation formatter has always rendered a compact
 * buyer-preference line (formatter.ts:177) but nothing ever passed the data.
 * This resolver reads the ALREADY-EXTRACTED `leads.preferences` row for a buyer
 * and narrows it to the exact subset the formatter renders, so no private field
 * (agentNotes, phone, source) can leak onto the agent's WhatsApp ping.
 */
import { and, eq } from 'drizzle-orm';
import {
  actorRecordPredicate,
  db,
  followMergedLead,
  leads,
  resolveWorkspaceScope,
  type LeadPreferences,
} from '@reeltor/db';

export interface EscalationPrefs {
  budgetMaxUsd?: number;
  beds?: number;
  neighborhoods?: string[];
  rentalQualification?: {
    incomeCoverageClaimed?: number;
    guaranteesAvailable?: string[];
    occupants?: string;
  };
}

/** Narrow LeadPreferences to the renderable subset. Null when nothing renders. */
export function toEscalationPrefs(
  prefs: LeadPreferences | null | undefined,
): EscalationPrefs | null {
  if (!prefs) return null;
  const out: EscalationPrefs = {};
  if (typeof prefs.budgetMaxUsd === 'number') out.budgetMaxUsd = prefs.budgetMaxUsd;
  if (typeof prefs.beds === 'number') out.beds = prefs.beds;
  if (Array.isArray(prefs.neighborhoods) && prefs.neighborhoods.length > 0) {
    out.neighborhoods = prefs.neighborhoods;
  }
  const q = prefs.rentalQualification;
  if (
    q &&
    (typeof q.incomeCoverageClaimed === 'number' ||
      (q.guaranteesAvailable?.length ?? 0) > 0 ||
      q.occupants)
  ) {
    out.rentalQualification = {
      incomeCoverageClaimed: q.incomeCoverageClaimed,
      guaranteesAvailable: q.guaranteesAvailable,
      occupants: q.occupants,
    };
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function createDrizzleLeadPrefs(
  userId: string,
): (buyerJid: string) => Promise<EscalationPrefs | null> {
  return async (buyerJid) => {
    const scope = await resolveWorkspaceScope(userId);
    const [row] = await db
      .select()
      .from(leads)
      .where(and(actorRecordPredicate(scope, leads), eq(leads.buyerJid, buyerJid)))
      .limit(1);
    if (!row) return null;
    return toEscalationPrefs((await followMergedLead(db, row)).preferences);
  };
}

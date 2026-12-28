import {
  claimDormantLeads,
  claimDormantWarnings,
  createNotification,
} from '@reeltor/db';

export interface LeadDormancySweepDeps {
  now(): Date;
  claimWarnings(now: Date): Promise<{ id: string; userId: string }[]>;
  claimDormant(now: Date): Promise<{ id: string; userId: string }[]>;
  notify(args: {
    userId: string;
    leadId: string;
    at: Date;
  }): Promise<void>;
}

export interface LeadDormancySweepResult {
  warned: number;
  slept: number;
}

/**
 * Hourly dormancy sweep: warn agencies about quiet qualified buyers (day 25),
 * then sleep them (day 30). Never-qualified enquiries sleep after 72h with no
 * warning. Sleeping never deletes a row.
 */
export async function runLeadDormancySweep(
  deps: LeadDormancySweepDeps,
): Promise<LeadDormancySweepResult> {
  const now = deps.now();
  const warnings = await deps.claimWarnings(now);
  for (const row of warnings) {
    try {
      await deps.notify({ userId: row.userId, leadId: row.id, at: now });
    } catch (err) {
      console.error(
        '[lead-dormancy-sweep] notify failed for',
        row.id,
        err instanceof Error ? err.message : err,
      );
    }
  }
  const slept = await deps.claimDormant(now);
  return { warned: warnings.length, slept: slept.length };
}

export const defaultLeadDormancySweepDeps: LeadDormancySweepDeps = {
  now: () => new Date(),
  claimWarnings: claimDormantWarnings,
  claimDormant: claimDormantLeads,
  async notify({ userId, leadId, at }) {
    await createNotification({
      userId,
      kind: 'lead_dormant_warning',
      data: { leadId },
      // A woken lead can go quiet again, and that is a new warning.
      dedupeKey: `lead_dormant_warning:${leadId}:${at.toISOString()}`,
    });
  },
};

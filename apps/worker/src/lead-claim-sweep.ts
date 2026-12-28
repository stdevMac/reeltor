import {
  claimUnclaimedEscalations,
  notifyOrgOwner,
  recordLeadEvent,
} from '@reeltor/db';

export interface LeadClaimSweepDeps {
  now(): Date;
  claimEscalations(
    now: Date,
  ): Promise<{ id: string; orgId: string; userId: string }[]>;
  notifyOwner(args: {
    orgId: string;
    leadId: string;
    assignedUserId: string;
    at: Date;
  }): Promise<void>;
  writeEvent(args: {
    leadId: string;
    assignedUserId: string;
  }): Promise<void>;
}

export interface LeadClaimSweepResult {
  escalated: number;
}

/**
 * 5-minute sweep: escalate leads that were assigned but never claimed within
 * the window. Notifies the org owner and writes a timeline event.
 */
export async function runLeadClaimSweep(
  deps: LeadClaimSweepDeps,
): Promise<LeadClaimSweepResult> {
  const now = deps.now();
  const rows = await deps.claimEscalations(now);
  for (const row of rows) {
    try {
      await deps.notifyOwner({
        orgId: row.orgId,
        leadId: row.id,
        assignedUserId: row.userId,
        at: now,
      });
    } catch (err) {
      console.error(
        '[lead-claim-sweep] notify failed for',
        row.id,
        err instanceof Error ? err.message : err,
      );
    }
    try {
      await deps.writeEvent({
        leadId: row.id,
        assignedUserId: row.userId,
      });
    } catch (err) {
      console.error(
        '[lead-claim-sweep] event failed for',
        row.id,
        err instanceof Error ? err.message : err,
      );
    }
  }
  return { escalated: rows.length };
}

export const defaultLeadClaimSweepDeps: LeadClaimSweepDeps = {
  now: () => new Date(),
  claimEscalations: claimUnclaimedEscalations,
  async notifyOwner({ orgId, leadId, assignedUserId, at }) {
    await notifyOrgOwner(
      orgId,
      'lead_unclaimed',
      { leadId, assignedUserId },
      // A reassigned lead can go unclaimed again, and that is a new alert.
      `lead_unclaimed:${leadId}:${at.toISOString()}`,
    );
  },
  async writeEvent({ leadId, assignedUserId }) {
    await recordLeadEvent({
      leadId,
      kind: 'assignment',
      source: 'system',
      data: { escalated: true, assignedUserId },
      body: 'Lead was not claimed in time; owner notified.',
    });
  },
};

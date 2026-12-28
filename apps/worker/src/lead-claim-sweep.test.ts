import { describe, expect, it, vi } from 'vitest';
import { runLeadClaimSweep } from './lead-claim-sweep';

describe('runLeadClaimSweep', () => {
  it('notifies the owner and writes an event for each escalated lead', async () => {
    const notifyOwner = vi.fn().mockResolvedValue(undefined);
    const writeEvent = vi.fn().mockResolvedValue(undefined);
    const res = await runLeadClaimSweep({
      now: () => new Date('2026-07-01T12:00:00Z'),
      claimEscalations: async () => [
        { id: 'lead-1', orgId: 'org-1', userId: 'agent-1' },
      ],
      notifyOwner,
      writeEvent,
    });
    expect(res).toEqual({ escalated: 1 });
    expect(notifyOwner).toHaveBeenCalledWith({
      orgId: 'org-1',
      leadId: 'lead-1',
      assignedUserId: 'agent-1',
      at: new Date('2026-07-01T12:00:00Z'),
    });
    expect(writeEvent).toHaveBeenCalledWith({
      leadId: 'lead-1',
      assignedUserId: 'agent-1',
    });
  });

  it('continues when notify throws', async () => {
    const writeEvent = vi.fn().mockResolvedValue(undefined);
    const res = await runLeadClaimSweep({
      now: () => new Date(),
      claimEscalations: async () => [
        { id: 'l1', orgId: 'o1', userId: 'u1' },
      ],
      notifyOwner: async () => {
        throw new Error('notify failed');
      },
      writeEvent,
    });
    expect(res.escalated).toBe(1);
    expect(writeEvent).toHaveBeenCalled();
  });
});

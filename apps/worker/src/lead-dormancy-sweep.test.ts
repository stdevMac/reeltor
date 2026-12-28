import { describe, expect, it, vi } from 'vitest';
import { runLeadDormancySweep } from './lead-dormancy-sweep';

describe('runLeadDormancySweep', () => {
  it('warns then sleeps, and only notifies on warnings', async () => {
    const notify = vi.fn().mockResolvedValue(undefined);
    const res = await runLeadDormancySweep({
      now: () => new Date('2026-07-01T12:00:00Z'),
      claimWarnings: async () => [
        { id: 'lead-warn', userId: 'user-1' },
      ],
      claimDormant: async () => [
        { id: 'lead-sleep', userId: 'user-2' },
      ],
      notify,
    });
    expect(res).toEqual({ warned: 1, slept: 1 });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({
      userId: 'user-1',
      leadId: 'lead-warn',
      at: new Date('2026-07-01T12:00:00Z'),
    });
  });

  it('continues sleeping even when notify throws', async () => {
    const claimDormant = vi.fn().mockResolvedValue([]);
    const res = await runLeadDormancySweep({
      now: () => new Date(),
      claimWarnings: async () => [{ id: 'l1', userId: 'u1' }],
      claimDormant,
      notify: async () => {
        throw new Error('notify failed');
      },
    });
    expect(res.warned).toBe(1);
    expect(claimDormant).toHaveBeenCalled();
  });
});

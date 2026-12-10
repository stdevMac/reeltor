import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockInsertOutbox, mockClaim } = vi.hoisted(() => ({
  mockInsertOutbox: vi.fn(),
  mockClaim: vi.fn(),
}));

vi.mock('@reeltor/db', async () => {
  const actual = await vi.importActual<any>('@reeltor/db');
  return {
    ...actual,
    db: { transaction: (fn: (tx: unknown) => unknown) => fn({}) },
    insertOutbox: mockInsertOutbox,
  };
});

import { runViewingOutcomeSweep } from './viewing-outcome-sweep.js';

const row = {
  id: 'v1',
  userId: 'u1',
  buyerName: 'Ana',
  startAt: new Date('2026-07-30T18:00:00Z'),
  listingLabel: 'Palermo 1200',
  personalE164: '+5491122223333',
  timezone: 'UTC',
  locale: 'es-AR',
};

describe('runViewingOutcomeSweep', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInsertOutbox.mockResolvedValue(undefined);
  });

  it('prompts once per ended viewing and stamps outcome_prompted_at', async () => {
    mockClaim.mockResolvedValueOnce([row]);
    const n = await runViewingOutcomeSweep({
      now: new Date('2026-07-30T19:30:00Z'),
      claimDueViewings: mockClaim,
    });
    expect(n).toBe(1);
    expect(mockClaim).toHaveBeenCalledWith(expect.anything(), new Date('2026-07-30T19:00:00Z'));
    expect(mockInsertOutbox).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        topic: 'viewing-notification',
        dedupeKey: 'viewing-outcome-prompt_v1',
        payload: {
          notification: expect.objectContaining({
            kind: 'agent_outcome_prompt',
            viewingId: 'v1',
            listingLabel: 'Palermo 1200',
            agentPersonalJid: '5491122223333@s.whatsapp.net',
          }),
        },
      }),
    );
  });

  it('skips an agent with no personal number instead of writing a dead prompt', async () => {
    mockClaim.mockResolvedValueOnce([{ ...row, personalE164: null }]);
    const n = await runViewingOutcomeSweep({
      now: new Date('2026-07-30T19:30:00Z'),
      claimDueViewings: mockClaim,
    });
    expect(n).toBe(0);
    expect(mockInsertOutbox).not.toHaveBeenCalled();
  });

  it('returns 0 when nothing is due', async () => {
    mockClaim.mockResolvedValueOnce([]);
    await expect(
      runViewingOutcomeSweep({ now: new Date(), claimDueViewings: mockClaim }),
    ).resolves.toBe(0);
  });
});

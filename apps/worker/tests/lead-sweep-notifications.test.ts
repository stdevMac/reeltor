import { beforeEach, describe, expect, it, vi } from 'vitest';

const dbMock = vi.hoisted(() => ({
  createNotification: vi.fn(async (_input: { dedupeKey: string }) => undefined),
  notifyOrgOwner: vi.fn(
    async (_org: string, _kind: string, _data: unknown, _dedupeKey: string) => undefined,
  ),
  recordLeadEvent: vi.fn(async () => undefined),
  claimDormantLeads: vi.fn(async () => []),
  claimDormantWarnings: vi.fn(async () => [{ id: 'lead-1', userId: 'u1' }]),
  claimUnclaimedEscalations: vi.fn(async () => [
    { id: 'lead-1', orgId: 'org-1', userId: 'u1' },
  ]),
}));
vi.mock('@reeltor/db', () => dbMock);

import { defaultLeadClaimSweepDeps, runLeadClaimSweep } from '../src/lead-claim-sweep.js';
import {
  defaultLeadDormancySweepDeps,
  runLeadDormancySweep,
} from '../src/lead-dormancy-sweep.js';

const FIRST = new Date('2026-03-01T12:00:00Z');
const LATER = new Date('2026-06-01T12:00:00Z');

beforeEach(() => vi.clearAllMocks());

describe('lead sweep notifications', () => {
  // Notifications with a repeated dedupe key are dropped for good.
  it('warns again when a woken lead goes quiet a second time', async () => {
    for (const at of [FIRST, LATER]) {
      await runLeadDormancySweep({ ...defaultLeadDormancySweepDeps, now: () => at });
    }
    const keys = dbMock.createNotification.mock.calls.map(([input]) => input.dedupeKey);
    expect(new Set(keys).size).toBe(2);
  });

  it('alerts the owner again when a reassigned lead is not claimed either', async () => {
    for (const at of [FIRST, LATER]) {
      await runLeadClaimSweep({ ...defaultLeadClaimSweepDeps, now: () => at });
    }
    const keys = dbMock.notifyOrgOwner.mock.calls.map((call) => call[3]);
    expect(new Set(keys).size).toBe(2);
  });
});

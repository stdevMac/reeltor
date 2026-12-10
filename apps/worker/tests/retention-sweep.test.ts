import { describe, expect, it, vi } from 'vitest';
import {
  CLOSED_ESCALATIONS_RETENTION_DAYS,
  isRetentionDryRun,
  RETENTION_BATCH_SIZE,
  runRetentionSweep,
  type RetentionSweepDeps,
} from '../src/retention-sweep';

const FIXED_NOW = new Date('2026-07-10T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

function baseDeps(
  overrides: Partial<RetentionSweepDeps> = {},
): RetentionSweepDeps {
  return {
    now: () => FIXED_NOW,
    dryRun: false,
    batchSize: RETENTION_BATCH_SIZE,
    findExpiredClosedEscalationIds: async () => [],
    deleteEscalations: async () => 0,
    ...overrides,
  };
}

describe('isRetentionDryRun', () => {
  it('defaults to true when unset (safe default)', () => {
    expect(isRetentionDryRun({})).toBe(true);
    expect(isRetentionDryRun({ RETENTION_DRY_RUN: '' })).toBe(true);
    expect(isRetentionDryRun({ RETENTION_DRY_RUN: 'true' })).toBe(true);
    expect(isRetentionDryRun({ RETENTION_DRY_RUN: '1' })).toBe(true);
  });

  it('only enables deletes on explicit false/0/no', () => {
    expect(isRetentionDryRun({ RETENTION_DRY_RUN: 'false' })).toBe(false);
    expect(isRetentionDryRun({ RETENTION_DRY_RUN: '0' })).toBe(false);
    expect(isRetentionDryRun({ RETENTION_DRY_RUN: 'no' })).toBe(false);
    expect(isRetentionDryRun({ RETENTION_DRY_RUN: 'FALSE' })).toBe(false);
  });
});

describe('runRetentionSweep', () => {
  it('uses CLOSED_ESCALATIONS_RETENTION_DAYS cutoff with a fixed clock', async () => {
    const findEscalations = vi.fn(async () => [] as string[]);

    const result = await runRetentionSweep(
      baseDeps({
        findExpiredClosedEscalationIds: findEscalations,
      }),
    );

    const expectedEscalations = new Date(
      FIXED_NOW.getTime() - CLOSED_ESCALATIONS_RETENTION_DAYS * DAY,
    );

    expect(findEscalations).toHaveBeenCalledWith(
      expectedEscalations,
      RETENTION_BATCH_SIZE,
    );
    expect(result.cutoffs).toEqual({
      closedEscalations: expectedEscalations.toISOString(),
    });
  });

  it('deletes expired closed escalations in live mode', async () => {
    const deleteEscalations = vi.fn(async (ids: string[]) => ids.length);

    const result = await runRetentionSweep(
      baseDeps({
        dryRun: false,
        findExpiredClosedEscalationIds: async () => ['e1', 'e2'],
        deleteEscalations,
      }),
    );

    expect(result.dryRun).toBe(false);
    expect(result.candidates).toEqual({ closedEscalations: 2 });
    expect(result.deleted).toEqual({ closedEscalations: 2 });
    expect(deleteEscalations).toHaveBeenCalledWith(['e1', 'e2']);
  });

  it('dry-run reports candidates and never calls delete handlers', async () => {
    const deleteEscalations = vi.fn(async () => 99);

    const result = await runRetentionSweep(
      baseDeps({
        dryRun: true,
        findExpiredClosedEscalationIds: async () => ['e-stale'],
        deleteEscalations,
      }),
    );

    expect(result.dryRun).toBe(true);
    expect(result.candidates).toEqual({ closedEscalations: 1 });
    expect(result.deleted).toEqual({ closedEscalations: 0 });
    expect(deleteEscalations).not.toHaveBeenCalled();
  });

  it('caps each category at batchSize (default 500)', async () => {
    const findEscalations = vi.fn(async (_c: Date, limit: number) => {
      expect(limit).toBe(500);
      return Array.from({ length: limit }, (_, i) => `e${i}`);
    });

    const result = await runRetentionSweep(
      baseDeps({
        dryRun: true,
        findExpiredClosedEscalationIds: findEscalations,
      }),
    );

    expect(result.candidates.closedEscalations).toBe(500);
  });

  it('does not delete open escalations (finder already filters closed only)', async () => {
    const deleteEscalations = vi.fn(async () => 0);
    await runRetentionSweep(
      baseDeps({
        dryRun: false,
        findExpiredClosedEscalationIds: async () => [],
        deleteEscalations,
      }),
    );
    expect(deleteEscalations).toHaveBeenCalledWith([]);
  });
});

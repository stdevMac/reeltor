import { describe, it, expect } from 'vitest';
import {
  CLIPS_PER_VIDEO,
  MAX_REROLLS_PER_VIDEO,
  VEO_SUBMISSION_COST_USD,
  veoSubmissionsPerVideo,
  videoVeoCogsUsd,
} from '../src/video-cost';

describe('video cost derivation', () => {
  it('bills one Veo submission per clip', () => {
    expect(CLIPS_PER_VIDEO).toBe(5);
    expect(veoSubmissionsPerVideo()).toBe(5);
  });

  it('adds the quality re-roll budget in the worst case', () => {
    expect(MAX_REROLLS_PER_VIDEO).toBe(2);
    expect(veoSubmissionsPerVideo({ worstCase: true })).toBe(7);
  });

  it('derives the documented $3.60 typical and $5.04 worst-case COGS', () => {
    expect(VEO_SUBMISSION_COST_USD).toBe(0.72);
    expect(videoVeoCogsUsd()).toBe(3.6);
    expect(videoVeoCogsUsd({ worstCase: true })).toBe(5.04);
  });

  it('moves the derived cost when the clip count moves', () => {
    // Guard intent: this is the assertion that breaks if somebody "optimizes"
    // CLIPS_PER_VIDEO without repricing. The numbers above are not free.
    expect(videoVeoCogsUsd()).toBeCloseTo(
      CLIPS_PER_VIDEO * VEO_SUBMISSION_COST_USD,
      10,
    );
  });
});

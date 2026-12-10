import { describe, expect, it } from 'vitest';
import { progressStepIndex } from './generation-progress';

describe('progressStepIndex', () => {
  const withTreatment = [3, 9, 22, 1]; // images, treatment, copy, render(hold)
  const withoutTreatment = [3, 22, 1]; // images, copy, render(hold)

  it('starts on the first step', () => {
    expect(progressStepIndex(0, withTreatment)).toBe(0);
    expect(progressStepIndex(2, withTreatment)).toBe(0);
  });

  it('advances on cumulative thresholds', () => {
    expect(progressStepIndex(3, withTreatment)).toBe(1); // past images (3s)
    expect(progressStepIndex(11, withTreatment)).toBe(1); // still in treatment
    expect(progressStepIndex(12, withTreatment)).toBe(2); // past 3+9
    expect(progressStepIndex(34, withTreatment)).toBe(3); // past 3+9+22
  });

  it('holds at the last step forever (action still pending)', () => {
    expect(progressStepIndex(600, withTreatment)).toBe(3);
    expect(progressStepIndex(600, withoutTreatment)).toBe(2);
  });

  it('skips treatment timing when treatment is off', () => {
    expect(progressStepIndex(4, withoutTreatment)).toBe(1);
    expect(progressStepIndex(25, withoutTreatment)).toBe(2);
  });

  it('is safe on an empty duration list', () => {
    expect(progressStepIndex(5, [])).toBe(0);
  });
});

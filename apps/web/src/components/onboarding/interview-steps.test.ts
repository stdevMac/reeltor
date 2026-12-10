import { describe, expect, it } from 'vitest';
import { INTERVIEW_STEPS, nextStep, prevStep } from './interview-steps';

describe('INTERVIEW_STEPS', () => {
  it('asks for the portal link immediately after the name', () => {
    expect(INTERVIEW_STEPS[0]).toBe('name');
    expect(INTERVIEW_STEPS[1]).toBe('listing');
  });

  it('keeps every original step exactly once', () => {
    expect([...INTERVIEW_STEPS].sort()).toEqual(
      ['focus', 'lang', 'listing', 'name', 'phone', 'where', 'wow'].sort(),
    );
  });

  it('ends on the wow step', () => {
    expect(INTERVIEW_STEPS[INTERVIEW_STEPS.length - 1]).toBe('wow');
  });

  it('walks forward and backward without falling off either end', () => {
    expect(nextStep('name')).toBe('listing');
    expect(prevStep('listing')).toBe('name');
    expect(prevStep('name')).toBe('name');
    expect(nextStep('wow')).toBe('wow');
  });
});

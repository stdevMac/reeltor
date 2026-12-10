/**
 * Interview step order, extracted from interview-chat.tsx so the ordering is
 * unit-testable and the back/next wiring cannot silently desync from it.
 *
 * The portal link moved from position 6 to position 2 (0069 activation work):
 * it is the only answer that produces the wow moment, so it must be asked
 * before the agent has any chance to bounce. The remaining profile questions
 * (focus, city, languages, phone) are still required before the wow screen but
 * are cheap to answer once the agent has seen their own listing come back.
 */
export const INTERVIEW_STEPS = [
  'name',
  'listing',
  'focus',
  'where',
  'lang',
  'phone',
  'wow',
] as const;

export type InterviewStep = (typeof INTERVIEW_STEPS)[number];

export function nextStep(step: InterviewStep): InterviewStep {
  const i = INTERVIEW_STEPS.indexOf(step);
  return INTERVIEW_STEPS[Math.min(i + 1, INTERVIEW_STEPS.length - 1)]!;
}

export function prevStep(step: InterviewStep): InterviewStep {
  const i = INTERVIEW_STEPS.indexOf(step);
  return INTERVIEW_STEPS[Math.max(i - 1, 0)]!;
}

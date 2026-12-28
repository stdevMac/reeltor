import {
  detectOptOut,
  detectViewingIntent,
  detectVisitChange,
  pickedTimeIndex,
} from '@reeltor/conversation';
import {
  decideViewingPolicy,
  type ViewingPolicyDeps,
  type ViewingPolicyInput,
} from '@reeltor/scheduling';

/**
 * Thin wrapper over the shared viewing policy in @reeltor/scheduling (moved
 * there so the public web chat can offer slots too). This module keeps the
 * wa-runner-facing API exactly as before: same ViewingDeps shape (detectors
 * are wired here, not by callers) and same decideViewing signature.
 */

export type ViewingDeps = Omit<
  ViewingPolicyDeps,
  'detectViewingIntent' | 'detectOptOut' | 'detectVisitChange' | 'pickedTimeIndex'
>;
export type ViewingInput = ViewingPolicyInput;
export type ViewingDecision =
  | { kind: 'answer'; text: string }
  | { kind: 'escalate'; reason: string; text: string }
  | null;

export async function decideViewing(
  input: ViewingInput,
  deps: ViewingDeps,
): Promise<ViewingDecision> {
  const out = await decideViewingPolicy(input, {
    ...deps,
    detectViewingIntent,
    detectOptOut,
    detectVisitChange,
    pickedTimeIndex,
  });
  if (!out) return null;
  if (out.kind === 'escalate') {
    return { kind: 'escalate', reason: out.reason, text: out.text };
  }
  return { kind: 'answer', text: out.text };
}

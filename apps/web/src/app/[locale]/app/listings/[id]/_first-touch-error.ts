/**
 * Pure mapping from a first-touch POST error code to the localized label
 * the modal should display.
 *
 * The route handler (and the advisory pre-check in _actions.ts) can return:
 *   not_paired           -> WhatsApp session can't deliver
 *   unauthorized_lead    -> lead/listing don't belong to this agent
 *   unauthorized_listing -> (same bucket, shown as the generic unauthorized line)
 *   insufficient_credits -> 0 message credits; the AI would escalate rather
 *                           than answer, so the agent must top up first. The
 *                           whole point of the advisory pre-check is to surface
 *                           this up front instead of telling the agent "sent"
 *                           and then silently un-metering.
 *   anything else        -> generic "couldn't send" fallback
 *
 * Extracted out of the React component so the branch coverage can be unit
 * tested without JSDOM, mirroring _pairing.ts.
 */

/** The subset of MatchingPanelLabels this mapping reads. */
export interface FirstTouchErrorLabels {
  modalError: string;
  modalErrorNotPaired: string;
  modalErrorUnauthorized: string;
  modalErrorInsufficientCredits: string;
  modalErrorCapReached: string;
  modalErrorPlanRequired: string;
  modalErrorTeamAccessRevoked: string;
  modalErrorTeamSubscriptionRequired: string;
  modalErrorOutsideWindow: string;
  modalErrorAlreadyContacted: string;
  modalErrorUnsupportedPeer: string;
}

export function firstTouchErrorLabel(
  code: string,
  labels: FirstTouchErrorLabels,
): string {
  switch (code) {
    case "not_paired":
      return labels.modalErrorNotPaired;
    case "unauthorized_lead":
    case "unauthorized_listing":
      return labels.modalErrorUnauthorized;
    case "insufficient_credits":
      return labels.modalErrorInsufficientCredits;
    case "cap_reached":
      return labels.modalErrorCapReached;
    case "plan_required":
      return labels.modalErrorPlanRequired;
    case "team_access_revoked":
      return labels.modalErrorTeamAccessRevoked;
    case "team_subscription_required":
      return labels.modalErrorTeamSubscriptionRequired;
    case "outside_window":
      return labels.modalErrorOutsideWindow;
    case "already_contacted":
      return labels.modalErrorAlreadyContacted;
    case "unsupported_peer":
      return labels.modalErrorUnsupportedPeer;
    default:
      return labels.modalError;
  }
}

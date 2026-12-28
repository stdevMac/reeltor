/**
 * Unit test for the first-touch modal's error-code -> label mapping.
 *
 * BILL-1 quality fix: the advisory 0-balance pre-check returns
 * 'insufficient_credits' (mapped to 402 by the REST route), but the modal
 * previously only branched on 'not_paired' and the two 'unauthorized_*'
 * codes, so an out-of-credits agent fell through to the generic label and
 * never learned they were out of message credits. This pins the dedicated
 * branch so the documented benefit of the pre-check is actually delivered.
 */
import { describe, expect, it } from "vitest";

import {
  firstTouchErrorLabel,
  type FirstTouchErrorLabels,
} from "../src/app/[locale]/app/listings/[id]/_first-touch-error";

const labels: FirstTouchErrorLabels = {
  modalError: "generic",
  modalErrorNotPaired: "not-paired",
  modalErrorUnauthorized: "unauthorized",
  modalErrorInsufficientCredits: "no-credits",
  modalErrorCapReached: "cap-reached",
  modalErrorPlanRequired: "plan-required",
  modalErrorTeamAccessRevoked: "team-access-revoked",
  modalErrorTeamSubscriptionRequired: "team-subscription-required",
  modalErrorOutsideWindow: "outside-window",
  modalErrorAlreadyContacted: "already-contacted",
  modalErrorUnsupportedPeer: "unsupported-peer",
};

describe("firstTouchErrorLabel", () => {
  it("maps not_paired to the not-paired label", () => {
    expect(firstTouchErrorLabel("not_paired", labels)).toBe("not-paired");
  });

  it("maps both unauthorized codes to the unauthorized label", () => {
    expect(firstTouchErrorLabel("unauthorized_lead", labels)).toBe(
      "unauthorized",
    );
    expect(firstTouchErrorLabel("unauthorized_listing", labels)).toBe(
      "unauthorized",
    );
  });

  it("maps insufficient_credits to the dedicated out-of-credits label (not the generic one)", () => {
    expect(firstTouchErrorLabel("insufficient_credits", labels)).toBe(
      "no-credits",
    );
  });

  it("maps cap_reached to the dedicated Team limit label", () => {
    expect(firstTouchErrorLabel("cap_reached", labels)).toBe("cap-reached");
  });

  it("maps Team authorization failures to actionable labels", () => {
    expect(firstTouchErrorLabel("team_access_revoked", labels)).toBe(
      "team-access-revoked",
    );
    expect(firstTouchErrorLabel("team_subscription_required", labels)).toBe(
      "team-subscription-required",
    );
  });

  it("maps outside_window to the dedicated 24h-window label", () => {
    expect(firstTouchErrorLabel("outside_window", labels)).toBe(
      "outside-window",
    );
  });

  it("falls back to the generic label for unknown / empty codes", () => {
    expect(firstTouchErrorLabel("unknown", labels)).toBe("generic");
    expect(firstTouchErrorLabel("empty_text", labels)).toBe("generic");
    expect(firstTouchErrorLabel("", labels)).toBe("generic");
  });
});

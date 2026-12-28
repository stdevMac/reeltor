import { describe, expect, it } from "vitest";
import { studioErrorSupport, type StudioErrorCode } from "./error-support";

const ALL_CODES: StudioErrorCode[] = [
  "subscription_required",
  "team_access_revoked",
  "team_subscription_required",
  "viewer_read_only",
  "unauthorized",
  "insufficient_credits",
  "listing_not_found",
  "photo_not_found",
  "no_photo",
  "no_public_photo",
  "missing_required_field",
  "invalid_template",
  "invalid_aspect",
  "generation_in_progress",
  "generation_result_unavailable",
  "insufficient_touchup_credits",
  "touchup_cap_reached",
  "render_failed",
  "upload_failed",
  "save_failed",
  "post_not_found",
  "rate_limited",
];

describe("studioErrorSupport", () => {
  it("maps every code to its errors.* message key", () => {
    for (const code of ALL_CODES) {
      expect(studioErrorSupport(code).messageKey).toBe(`errors.${code}`);
    }
  });

  it("marks transient generation failures as retryable", () => {
    for (const code of [
      "render_failed",
      "upload_failed",
      "save_failed",
      "generation_in_progress",
    ] as const) {
      expect(studioErrorSupport(code).retryable).toBe(true);
    }
  });

  it("does not mark validation or credit failures as retryable", () => {
    for (const code of [
      "insufficient_credits",
      "touchup_cap_reached",
      "no_photo",
      "missing_required_field",
      "subscription_required",
      "generation_result_unavailable",
      "rate_limited",
    ] as const) {
      expect(studioErrorSupport(code).retryable).toBe(false);
    }
  });

  it("offers the billing link only on credit and subscription failures", () => {
    expect(studioErrorSupport("insufficient_credits").billing).toBe(true);
    expect(studioErrorSupport("insufficient_touchup_credits").billing).toBe(
      true,
    );
    expect(studioErrorSupport("subscription_required").billing).toBe(true);
    expect(studioErrorSupport("team_subscription_required").billing).toBe(true);
    expect(studioErrorSupport("team_access_revoked").billing).toBe(false);
    expect(studioErrorSupport("touchup_cap_reached").billing).toBe(false);
    expect(studioErrorSupport("render_failed").billing).toBe(false);
    expect(studioErrorSupport("post_not_found").billing).toBe(false);
  });
});

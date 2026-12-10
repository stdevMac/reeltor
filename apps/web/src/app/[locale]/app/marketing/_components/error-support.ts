import type { GenerateError } from "../_actions";

/** Every error code any marketing server action can return to this tab. */
export type StudioErrorCode =
  | GenerateError
  | "post_not_found"
  | "rate_limited"
  | "network";

/** Transient failures the user can fix by pressing Retry with the same requestId. */
const RETRYABLE: ReadonlySet<StudioErrorCode> = new Set([
  "render_failed",
  "upload_failed",
  "save_failed",
  "generation_in_progress",
  "network",
]);

/** Failures fixed on the billing page (credits or subscription). */
const BILLING: ReadonlySet<StudioErrorCode> = new Set([
  "insufficient_credits",
  "insufficient_touchup_credits",
  "subscription_required",
  "team_subscription_required",
]);

export interface StudioErrorSupport {
  messageKey: `errors.${StudioErrorCode}`;
  retryable: boolean;
  billing: boolean;
}

export function studioErrorSupport(code: StudioErrorCode): StudioErrorSupport {
  return {
    messageKey: `errors.${code}`,
    retryable: RETRYABLE.has(code),
    billing: BILLING.has(code),
  };
}

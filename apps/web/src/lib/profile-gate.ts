//
// Single source of truth for "is this agent profile complete enough to use the
// app?" Consumed by BOTH the funnel gate (app layout) and the onboarding page
// so the two can never disagree — a past divergence (layout required >=1
// language, onboarding only required a row to exist) produced an infinite
// /app/onboarding/interview <-> /app/listings redirect loop for any profile with empty
// languages. Mirror of the agent_profile NOT-NULL/CHECK guarantees: slug and a
// >=2-char displayName are always present once set; languages is the field a
// user can empty via Settings, so it is the meaningful gate here.
export interface ProfileGateInput {
  slug?: string | null;
  displayName?: string | null;
  languages?: string[] | null;
  personalWhatsappE164?: string | null;
}

export interface ProfileGateOptions {
  whatsappEnabled?: boolean;
}

const PERSONAL_WA_RE = /^\+[1-9][0-9]{6,14}$/;

export function isProfileComplete(
  p: ProfileGateInput | null | undefined,
  opts?: ProfileGateOptions,
): boolean {
  if (!p) return false;
  const whatsappEnabled = opts?.whatsappEnabled ?? true;
  return Boolean(
    p.slug &&
      (p.displayName?.trim().length ?? 0) >= 2 &&
      (p.languages?.length ?? 0) >= 1 &&
      (!whatsappEnabled || PERSONAL_WA_RE.test(p.personalWhatsappE164?.trim() ?? '')),
  );
}

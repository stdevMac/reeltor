/**
 * Pure gate decision for the /app layout. Returns the locale-less path to
 * redirect to, or null to allow. The caller adds the locale prefix.
 */
const INTERVIEW = '/app/onboarding/interview';
const TEAM = '/app/team';
const ADMIN = '/app/admin';
const SETTINGS = '/app/settings';

export interface GateInput {
  stripped: string;
  profileComplete: boolean;
  isAdmin?: boolean;
}

export interface GateDecision {
  redirectTo: string | null;
}

export function decideAppGate(input: GateInput): GateDecision {
  const { stripped, profileComplete, isAdmin } = input;
  if (stripped.length === 0) return { redirectTo: null };
  if (stripped.startsWith(ADMIN)) return { redirectTo: null };
  if (isAdmin && (stripped === SETTINGS || stripped.startsWith(`${SETTINGS}/`))) {
    return { redirectTo: null };
  }
  if (stripped === TEAM || stripped.startsWith(`${TEAM}/`)) {
    return { redirectTo: null };
  }
  const isInterview = stripped.startsWith(INTERVIEW);
  if (!profileComplete && !isInterview) return { redirectTo: INTERVIEW };
  return { redirectTo: null };
}

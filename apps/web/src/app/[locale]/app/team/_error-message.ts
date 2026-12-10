import type { useTranslations } from 'next-intl';

/**
 * The set of error codes the team server actions can return (action guards +
 * db-layer OrgError codes + the typed InvitationError codes). Any code outside
 * this set (or an unexpected raw message) resolves to the generic message, so a
 * new or renamed server code can never surface a missing-translation crash to
 * the user.
 */
export const KNOWN_CODES = new Set<string>([
  'invalid_input',
  'name_too_short',
  'name_too_long',
  'name_invalid',
  'plan_no_team',
  'billing_past_due',
  'team_contact_sales',
  'already_owns_org',
  'seat_limit_reached',
  'cannot_change_owner',
  'cannot_remove_owner',
  'owner_only',
  'owner_cap_forbidden',
  'cannot_cap_self',
  'forbidden',
  'org_not_found',
  'owner_cannot_switch',
  'owner_cannot_leave',
  'not_a_member',
  'reassignment_required',
  'reassignment_conflict',
  'unresolved_reassignment',
  'active_team_work',
  // Deliberately NOT listed: 'viewer_read_only'. Two different flows raise it —
  // reassign.ts means "the target you picked is a viewer", _actions.ts means
  // "you are a viewer" — and one string cannot say both without misleading one
  // of them. Both fall back to the generic message until each gets its own code.
  'workspace_mutation_in_progress',
  'already_in_team',
  'invitation_not_found',
  'invitation_not_pending',
  'invitation_expired',
  'invitation_email_mismatch',
  'owner_cannot_join',
]);

/**
 * Resolve a team action error code to a localized message under the `team`
 * namespace. `t` must be a translator scoped to `team` (useTranslations('team')
 * or getTranslations({ namespace: 'team' })). Unknown codes fall back to the
 * generic message.
 */
export function teamErrorMessage(
  code: string | undefined,
  t: ReturnType<typeof useTranslations>,
): string {
  if (code && KNOWN_CODES.has(code)) {
    return t(`errors.${code}` as 'errors.generic');
  }
  return t('errors.generic');
}

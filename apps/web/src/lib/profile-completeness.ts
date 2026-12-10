// Public-profile completeness. `getActivationState` only checks that an
// agent_profile ROW exists — it never checks whether the fields that make the
// public profile (and the listing share-page agent card) look trustworthy are
// actually filled. An agent who set only a display name gets a bare "M / Name"
// card with no photo, specialty, city, or bio. This computes which of those
// buyer-facing fields are still empty so Settings can nudge the agent to
// finish. displayName is intentionally excluded — it's required at onboarding
// and always present.

export const PUBLIC_PROFILE_FIELDS = ['avatar', 'specialty', 'city', 'bio'] as const;
export type ProfilePublicField = (typeof PUBLIC_PROFILE_FIELDS)[number];

export interface ProfileForCompleteness {
  avatarR2Key?: string | null;
  specialty?: string | null;
  city?: string | null;
  bio?: string | null;
}

/**
 * The buyer-facing profile fields that are still empty, in display order.
 * Whitespace-only strings count as empty. Returns [] when the profile is
 * complete.
 */
export function publicProfileGaps(
  p: ProfileForCompleteness,
): ProfilePublicField[] {
  const isMissing: Record<
    ProfilePublicField,
    (profile: ProfileForCompleteness) => boolean
  > = {
    avatar: (profile) => !profile.avatarR2Key,
    specialty: (profile) => !profile.specialty?.trim(),
    city: (profile) => !profile.city?.trim(),
    bio: (profile) => !profile.bio?.trim(),
  };
  return PUBLIC_PROFILE_FIELDS.filter((field) => isMissing[field](p));
}

import type { User } from '@reeltor/db';

/**
 * GET /api/me hydrates the signed-in agent's own profile. Explicit allowlist
 * so internal columns (password hashes, session versions, etc.) never leak
 * into the JSON bag.
 */
export function toPublicMeUser(user: User) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    image: user.image,
    locale: user.locale,
    brandName: user.brandName,
    brandLogoR2Key: user.brandLogoR2Key,
    isDemo: user.isDemo,
    activeOrgId: user.activeOrgId,
    createdAt: user.createdAt,
  };
}

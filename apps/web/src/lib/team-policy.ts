import { env } from '@/env';

/**
 * Default maximum number of members per team workspace when MAX_TEAM_MEMBERS
 * is not explicitly configured in env.
 */
export const DEFAULT_MAX_TEAM_MEMBERS = 50;

/**
 * Maximum number of members allowed in a team workspace (controlled by the
 * optional MAX_TEAM_MEMBERS env var).
 */
export function maxTeamMembers(): number {
  const raw = process.env.MAX_TEAM_MEMBERS?.trim();
  if (raw) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return env.MAX_TEAM_MEMBERS ?? DEFAULT_MAX_TEAM_MEMBERS;
}

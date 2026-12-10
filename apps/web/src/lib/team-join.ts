import { and, desc, eq, gt, isNull, or } from 'drizzle-orm';
import {
  acceptInvitation,
  countActiveMembers,
  db,
  InvitationError,
  organizations,
  orgInvitations,
  orgMembers,
  type OrgMember,
} from '@reeltor/db';
import { maxTeamMembers } from '@/lib/team-policy';

/**
 * Maximum member cap for a team workspace (controlled by MAX_TEAM_MEMBERS env var).
 */
export async function seatCapForOwner(_ownerUserId: string): Promise<number> {
  return maxTeamMembers();
}

export async function autoAcceptPendingInvitation(input: {
  email: string;
  userId: string;
}): Promise<OrgMember | null> {
  const email = input.email.trim().toLowerCase();
  const now = new Date();
  const [invite] = await db
    .select({
      id: orgInvitations.id,
      token: orgInvitations.token,
      orgId: orgInvitations.orgId,
      ownerUserId: organizations.ownerUserId,
    })
    .from(orgInvitations)
    .innerJoin(organizations, eq(organizations.id, orgInvitations.orgId))
    .where(
      and(
        eq(orgInvitations.email, email),
        eq(orgInvitations.status, 'pending'),
        or(isNull(orgInvitations.expiresAt), gt(orgInvitations.expiresAt, now)),
      ),
    )
    .orderBy(desc(orgInvitations.createdAt))
    .limit(1);
  if (!invite) return null;

  const [already] = await db
    .select({ id: orgMembers.id })
    .from(orgMembers)
    .where(
      and(
        eq(orgMembers.orgId, invite.orgId),
        eq(orgMembers.userId, input.userId),
        eq(orgMembers.status, 'active'),
      ),
    );
  const seatLimit = await seatCapForOwner(invite.ownerUserId);
  if (!already) {
    const active = await countActiveMembers(invite.orgId);
    if (active + 1 > seatLimit) return null;
  }

  try {
    return await acceptInvitation(
      { token: invite.token, userId: input.userId },
      { seatLimit, invitationId: invite.id },
    );
  } catch (err) {
    if (
      err instanceof InvitationError &&
      (err.code === 'seat_limit_reached' || err.code === 'already_in_team')
    ) {
      return null;
    }
    throw err;
  }
}

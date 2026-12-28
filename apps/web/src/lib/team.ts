import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  agentProfile,
  db,
  leads,
  listPendingInvitations,
  listings,
  orgMembers,
  usageCounters,
  users,
  utcMonthPeriodKey,
  type OrgRole,
} from '@reeltor/db';

export interface TeamMemberView {
  userId: string;
  name: string;
  email: string;
  role: OrgRole;
  isOwner: boolean;
  acceptingLeads: boolean;
  caps: {
    video: number | null;
    message: number | null;
    touchup: number | null;
  };
  usage: {
    video: number;
    message: number;
    touchup: number;
  };
  activity: {
    activeListings: number;
    leads: number;
  };
}

export interface TeamActivityAssigneeView extends TeamMemberView {
  isActive: boolean;
}

export interface PendingInviteView {
  id: string;
  email: string;
  role: OrgRole;
  /** Join-link secret: hand it to managers only. */
  token: string;
}

export interface TeammateView {
  userId: string;
  name: string;
  role: OrgRole;
  isOwner: boolean;
}

export async function listTeammates(
  orgId: string,
  ownerUserId: string,
): Promise<TeammateView[]> {
  const rows = await db
    .select({
      userId: orgMembers.userId,
      role: orgMembers.role,
      email: users.email,
      userName: users.name,
      displayName: agentProfile.displayName,
    })
    .from(orgMembers)
    .innerJoin(users, eq(users.id, orgMembers.userId))
    .leftJoin(agentProfile, eq(agentProfile.userId, orgMembers.userId))
    .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.status, 'active')))
    .orderBy(orgMembers.createdAt);
  return rows.map((r) => ({
    userId: r.userId,
    name: r.displayName?.trim() || r.userName?.trim() || r.email,
    role: r.role,
    isOwner: r.userId === ownerUserId,
  }));
}

export interface TeamOverview {
  members: TeamMemberView[];
  activityAssignees: TeamActivityAssigneeView[];
  pendingInvites: PendingInviteView[];
  seats: number;
}

async function getMembersUsageThisPeriod(
  memberIds: string[],
  orgId: string,
): Promise<Map<string, { video: number; message: number; touchup: number }>> {
  const map = new Map<
    string,
    { video: number; message: number; touchup: number }
  >();
  if (memberIds.length === 0) return map;
  const periodKey = utcMonthPeriodKey();
  const rows = await db
    .select({
      memberUserId: usageCounters.memberUserId,
      kind: usageCounters.kind,
      count: usageCounters.count,
    })
    .from(usageCounters)
    .where(
      and(
        eq(usageCounters.orgId, orgId),
        eq(usageCounters.periodKey, periodKey),
        inArray(usageCounters.memberUserId, memberIds),
      ),
    );
  for (const r of rows) {
    if (!r.memberUserId) continue;
    const entry = map.get(r.memberUserId) ?? { video: 0, message: 0, touchup: 0 };
    if (r.kind === 'video') entry.video = r.count;
    else if (r.kind === 'message') entry.message = r.count;
    else if (r.kind === 'touchup') entry.touchup = r.count;
    map.set(r.memberUserId, entry);
  }
  return map;
}

export async function getTeamOverview(
  orgId: string,
  ownerUserId: string,
  _poolForUserId?: string,
): Promise<TeamOverview> {
  const allMemberRows = await db
    .select({
      userId: orgMembers.userId,
      role: orgMembers.role,
      video: orgMembers.monthlyVideoCap,
      message: orgMembers.monthlyMessageCap,
      touchup: orgMembers.monthlyTouchupCap,
      acceptingLeads: orgMembers.acceptingLeads,
      email: users.email,
      userName: users.name,
      displayName: agentProfile.displayName,
      status: orgMembers.status,
    })
    .from(orgMembers)
    .innerJoin(users, eq(users.id, orgMembers.userId))
    .leftJoin(agentProfile, eq(agentProfile.userId, orgMembers.userId))
    .where(eq(orgMembers.orgId, orgId))
    .orderBy(orgMembers.createdAt);

  const memberRows = allMemberRows.filter((m) => m.status === 'active');
  const memberIds = memberRows.map((m) => m.userId);

  const [listingRows, leadRows, usageByUser, invRows] = await Promise.all([
    db
      .select({
        userId: listings.userId,
        n: sql<number>`count(*)::int`,
      })
      .from(listings)
      .where(and(eq(listings.orgId, orgId), eq(listings.status, 'active')))
      .groupBy(listings.userId),
    db
      .select({ userId: leads.userId, n: sql<number>`count(*)::int` })
      .from(leads)
      .where(and(eq(leads.orgId, orgId), isNull(leads.mergedIntoLeadId)))
      .groupBy(leads.userId),
    getMembersUsageThisPeriod(memberIds, orgId),
    listPendingInvitations(orgId),
  ]);
  const listingsByUser = new Map(listingRows.map((r) => [r.userId, r.n]));
  const leadsByUser = new Map(leadRows.map((r) => [r.userId, r.n]));

  const members: TeamMemberView[] = memberRows.map((m) => ({
    userId: m.userId,
    name: m.displayName?.trim() || m.userName?.trim() || m.email,
    email: m.email,
    role: m.role,
    isOwner: m.userId === ownerUserId,
    acceptingLeads: m.acceptingLeads,
    caps: { video: m.video, message: m.message, touchup: m.touchup },
    usage: usageByUser.get(m.userId) ?? { video: 0, message: 0, touchup: 0 },
    activity: {
      activeListings: listingsByUser.get(m.userId) ?? 0,
      leads: leadsByUser.get(m.userId) ?? 0,
    },
  }));
  const activeById = new Map(members.map((m) => [m.userId, m]));
  const activityAssignees: TeamActivityAssigneeView[] = allMemberRows.map(
    (m) => ({
      ...(activeById.get(m.userId) ?? {
        userId: m.userId,
        name: m.displayName?.trim() || m.userName?.trim() || m.email,
        email: m.email,
        role: m.role,
        isOwner: m.userId === ownerUserId,
        acceptingLeads: m.acceptingLeads,
        caps: { video: m.video, message: m.message, touchup: m.touchup },
        usage: { video: 0, message: 0, touchup: 0 },
        activity: {
          activeListings: listingsByUser.get(m.userId) ?? 0,
          leads: leadsByUser.get(m.userId) ?? 0,
        },
      }),
      isActive: m.status === 'active',
    }),
  );

  const pendingInvites: PendingInviteView[] = invRows.map((inv) => ({
    id: inv.id,
    email: inv.email,
    role: inv.role,
    token: inv.token,
  }));

  return {
    members,
    activityAssignees,
    pendingInvites,
    seats: members.length,
  };
}

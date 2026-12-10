import { sql, eq, desc, and } from 'drizzle-orm';
import { db } from './client';
import {
  users,
  listings,
  videos,
  whatsappSessions,
  conversations,
  leads,
  marketingPosts,
  viewings,
  adminAuditLog,
  organizations,
  orgMembers,
  type OrgMemberStatus,
  type OrgRole,
} from './schema';
import {
  type AdminScopeActivity,
  queryMemberTeamActivity,
  queryPersonalScopeActivity,
} from './admin-organization-detail';
import { countActiveMembers } from './org';

export interface UserDetailOrganization {
  id: string;
  name: string;
  slug: string;
  role: OrgRole;
  membershipStatus: OrgMemberStatus;
  isOwner: boolean;
  isActiveOrg: boolean;
  activeMemberCount: number;
  activity: AdminScopeActivity;
}

export interface UserDetail {
  id: string;
  email: string;
  role: 'admin' | 'member';
  createdAt: Date;
  organization: UserDetailOrganization | null;
  personalActivity: AdminScopeActivity;
  recentVideos: Array<{ id: string; status: string; error: string | null; createdAt: Date }>;
  recentAudit: Array<{ actorEmail: string; action: string; createdAt: Date }>;
  counts: {
    listings: number;
    videos: number;
    failedVideos: number;
    conversations: number;
    leads: number;
    qualifiedLeads: number;
    marketingPosts: number;
    viewings: number;
    pendingViewings: number;
  };
  whatsapp: { connected: boolean; lastDisconnectReason: string | null } | null;
}

async function loadActiveOrganizationLens(
  userId: string,
  activeOrgId: string | null,
): Promise<UserDetailOrganization | null> {
  const [membership] = await db
    .select({
      orgId: orgMembers.orgId,
      role: orgMembers.role,
      status: orgMembers.status,
      orgName: organizations.name,
      orgSlug: organizations.slug,
      ownerUserId: organizations.ownerUserId,
    })
    .from(orgMembers)
    .innerJoin(organizations, eq(organizations.id, orgMembers.orgId))
    .where(and(eq(orgMembers.userId, userId), eq(orgMembers.status, 'active')))
    .limit(1);
  if (!membership) return null;

  const [activeMemberCount, activity] = await Promise.all([
    countActiveMembers(membership.orgId),
    queryMemberTeamActivity(userId, membership.orgId),
  ]);

  return {
    id: membership.orgId,
    name: membership.orgName,
    slug: membership.orgSlug,
    role: membership.role,
    membershipStatus: membership.status,
    isOwner: membership.ownerUserId === userId,
    isActiveOrg: activeOrgId === membership.orgId,
    activeMemberCount,
    activity,
  };
}

export async function queryUserDetail(userId: string): Promise<UserDetail | null> {
  const [u] = await db
    .select({
      id: users.id,
      email: users.email,
      role: users.role,
      createdAt: users.createdAt,
      activeOrgId: users.activeOrgId,
    })
    .from(users)
    .where(eq(users.id, userId));
  if (!u) return null;

  const [listingCount] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(listings)
    .where(eq(listings.userId, userId));
  const [videoCounts] = await db
    .select({
      n: sql<number>`count(*)::int`,
      failed: sql<number>`count(*) FILTER (WHERE ${videos.status} = 'failed')::int`,
    })
    .from(videos)
    .where(eq(videos.userId, userId));
  const [conversationCount] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(conversations)
    .where(eq(conversations.userId, userId));
  const [leadCounts] = await db
    .select({
      n: sql<number>`count(*)::int`,
      qualified: sql<number>`count(*) FILTER (WHERE ${leads.state} = 'qualified')::int`,
    })
    .from(leads)
    .where(eq(leads.userId, userId));
  const [marketingCount] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(marketingPosts)
    .where(eq(marketingPosts.userId, userId));
  const [viewingCounts] = await db
    .select({
      n: sql<number>`count(*)::int`,
      pending: sql<number>`count(*) FILTER (WHERE ${viewings.status} = 'pending')::int`,
    })
    .from(viewings)
    .where(eq(viewings.userId, userId));
  const recentVideos = await db
    .select({
      id: videos.id,
      status: videos.status,
      error: videos.error,
      createdAt: videos.createdAt,
    })
    .from(videos)
    .where(eq(videos.userId, userId))
    .orderBy(desc(videos.createdAt))
    .limit(5);
  const recentAudit = await db
    .select({
      actorEmail: adminAuditLog.actorEmail,
      action: adminAuditLog.action,
      createdAt: adminAuditLog.createdAt,
    })
    .from(adminAuditLog)
    .where(eq(adminAuditLog.targetId, userId))
    .orderBy(desc(adminAuditLog.createdAt))
    .limit(10);
  const [wa] = await db
    .select({
      workJid: whatsappSessions.workJid,
      lastConnectedAt: whatsappSessions.lastConnectedAt,
      lastDisconnectReason: whatsappSessions.lastDisconnectReason,
    })
    .from(whatsappSessions)
    .where(eq(whatsappSessions.userId, userId));

  const [organization, personalActivity] = await Promise.all([
    loadActiveOrganizationLens(userId, u.activeOrgId),
    queryPersonalScopeActivity(userId),
  ]);

  return {
    id: u.id,
    email: u.email,
    role: u.role,
    createdAt: u.createdAt,
    organization,
    personalActivity,
    recentVideos,
    recentAudit,
    counts: {
      listings: listingCount?.n ?? 0,
      videos: videoCounts?.n ?? 0,
      failedVideos: videoCounts?.failed ?? 0,
      conversations: conversationCount?.n ?? 0,
      leads: leadCounts?.n ?? 0,
      qualifiedLeads: leadCounts?.qualified ?? 0,
      marketingPosts: marketingCount?.n ?? 0,
      viewings: viewingCounts?.n ?? 0,
      pendingViewings: viewingCounts?.pending ?? 0,
    },
    whatsapp: wa
      ? {
          connected: Boolean(wa.workJid && wa.lastConnectedAt && !wa.lastDisconnectReason),
          lastDisconnectReason: wa.lastDisconnectReason,
        }
      : null,
  };
}

export const getAdminUserDetail = queryUserDetail;

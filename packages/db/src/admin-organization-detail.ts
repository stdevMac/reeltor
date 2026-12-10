import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { db } from './client';
import { countActiveMembers } from './org';
import {
  listings,
  organizations,
  orgMembers,
  users,
  videos,
  conversations,
  leads,
  marketingPosts,
  viewings,
  type OrgMemberStatus,
  type OrgRole,
} from './schema';

export type AdminOrganizationMember = {
  userId: string;
  email: string;
  role: OrgRole;
  status: OrgMemberStatus;
  isOwner: boolean;
  joinedAt: Date;
};

export type AdminScopeActivity = {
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

export type AdminOrganizationDetail = {
  id: string;
  name: string;
  slug: string;
  brandName: string | null;
  createdAt: Date;
  owner: { userId: string; email: string };
  activeMemberCount: number;
  activity: AdminScopeActivity;
  members: AdminOrganizationMember[];
};

export async function queryOrgScopeActivity(
  orgId: string,
): Promise<AdminScopeActivity> {
  const [listingCount] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(listings)
    .where(eq(listings.orgId, orgId));
  const [videoCounts] = await db
    .select({
      n: sql<number>`count(*)::int`,
      failed: sql<number>`count(*) FILTER (WHERE ${videos.status} = 'failed')::int`,
    })
    .from(videos)
    .where(eq(videos.orgId, orgId));
  const [conversationCount] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(conversations)
    .where(eq(conversations.orgId, orgId));
  const [leadCounts] = await db
    .select({
      n: sql<number>`count(*)::int`,
      qualified: sql<number>`count(*) FILTER (WHERE ${leads.state} = 'qualified')::int`,
    })
    .from(leads)
    .where(eq(leads.orgId, orgId));
  const [marketingCount] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(marketingPosts)
    .where(eq(marketingPosts.orgId, orgId));
  const [viewingCounts] = await db
    .select({
      n: sql<number>`count(*)::int`,
      pending: sql<number>`count(*) FILTER (WHERE ${viewings.status} = 'pending')::int`,
    })
    .from(viewings)
    .where(eq(viewings.orgId, orgId));

  return {
    listings: listingCount?.n ?? 0,
    videos: videoCounts?.n ?? 0,
    failedVideos: videoCounts?.failed ?? 0,
    conversations: conversationCount?.n ?? 0,
    leads: leadCounts?.n ?? 0,
    qualifiedLeads: leadCounts?.qualified ?? 0,
    marketingPosts: marketingCount?.n ?? 0,
    viewings: viewingCounts?.n ?? 0,
    pendingViewings: viewingCounts?.pending ?? 0,
  };
}

export async function queryPersonalScopeActivity(
  userId: string,
): Promise<AdminScopeActivity> {
  const [listingCount] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(listings)
    .where(and(eq(listings.userId, userId), isNull(listings.orgId)));
  const [videoCounts] = await db
    .select({
      n: sql<number>`count(*)::int`,
      failed: sql<number>`count(*) FILTER (WHERE ${videos.status} = 'failed')::int`,
    })
    .from(videos)
    .where(and(eq(videos.userId, userId), isNull(videos.orgId)));
  const [conversationCount] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(conversations)
    .where(and(eq(conversations.userId, userId), isNull(conversations.orgId)));
  const [leadCounts] = await db
    .select({
      n: sql<number>`count(*)::int`,
      qualified: sql<number>`count(*) FILTER (WHERE ${leads.state} = 'qualified')::int`,
    })
    .from(leads)
    .where(and(eq(leads.userId, userId), isNull(leads.orgId)));
  const [marketingCount] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(marketingPosts)
    .where(and(eq(marketingPosts.userId, userId), isNull(marketingPosts.orgId)));
  const [viewingCounts] = await db
    .select({
      n: sql<number>`count(*)::int`,
      pending: sql<number>`count(*) FILTER (WHERE ${viewings.status} = 'pending')::int`,
    })
    .from(viewings)
    .where(and(eq(viewings.userId, userId), isNull(viewings.orgId)));

  return {
    listings: listingCount?.n ?? 0,
    videos: videoCounts?.n ?? 0,
    failedVideos: videoCounts?.failed ?? 0,
    conversations: conversationCount?.n ?? 0,
    leads: leadCounts?.n ?? 0,
    qualifiedLeads: leadCounts?.qualified ?? 0,
    marketingPosts: marketingCount?.n ?? 0,
    viewings: viewingCounts?.n ?? 0,
    pendingViewings: viewingCounts?.pending ?? 0,
  };
}

export async function queryMemberTeamActivity(
  userId: string,
  orgId: string,
): Promise<AdminScopeActivity> {
  const [listingCount] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(listings)
    .where(and(eq(listings.userId, userId), eq(listings.orgId, orgId)));
  const [videoCounts] = await db
    .select({
      n: sql<number>`count(*)::int`,
      failed: sql<number>`count(*) FILTER (WHERE ${videos.status} = 'failed')::int`,
    })
    .from(videos)
    .where(and(eq(videos.userId, userId), eq(videos.orgId, orgId)));
  const [conversationCount] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(conversations)
    .where(and(eq(conversations.userId, userId), eq(conversations.orgId, orgId)));
  const [leadCounts] = await db
    .select({
      n: sql<number>`count(*)::int`,
      qualified: sql<number>`count(*) FILTER (WHERE ${leads.state} = 'qualified')::int`,
    })
    .from(leads)
    .where(and(eq(leads.userId, userId), eq(leads.orgId, orgId)));
  const [marketingCount] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(marketingPosts)
    .where(and(eq(marketingPosts.userId, userId), eq(marketingPosts.orgId, orgId)));
  const [viewingCounts] = await db
    .select({
      n: sql<number>`count(*)::int`,
      pending: sql<number>`count(*) FILTER (WHERE ${viewings.status} = 'pending')::int`,
    })
    .from(viewings)
    .where(and(eq(viewings.userId, userId), eq(viewings.orgId, orgId)));

  return {
    listings: listingCount?.n ?? 0,
    videos: videoCounts?.n ?? 0,
    failedVideos: videoCounts?.failed ?? 0,
    conversations: conversationCount?.n ?? 0,
    leads: leadCounts?.n ?? 0,
    qualifiedLeads: leadCounts?.qualified ?? 0,
    marketingPosts: marketingCount?.n ?? 0,
    viewings: viewingCounts?.n ?? 0,
    pendingViewings: viewingCounts?.pending ?? 0,
  };
}

export async function getAdminOrganizationDetail(
  orgId: string,
): Promise<AdminOrganizationDetail | null> {
  const [org] = await db
    .select({
      id: organizations.id,
      name: organizations.name,
      slug: organizations.slug,
      brandName: organizations.brandName,
      createdAt: organizations.createdAt,
      ownerUserId: organizations.ownerUserId,
    })
    .from(organizations)
    .where(eq(organizations.id, orgId));
  if (!org) return null;

  const [ownerUser] = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(eq(users.id, org.ownerUserId));
  if (!ownerUser) return null;

  const [activeMemberCount, activity, memberRows] = await Promise.all([
    countActiveMembers(orgId),
    queryOrgScopeActivity(orgId),
    db
      .select({
        userId: orgMembers.userId,
        email: users.email,
        role: orgMembers.role,
        status: orgMembers.status,
        joinedAt: orgMembers.createdAt,
      })
      .from(orgMembers)
      .innerJoin(users, eq(users.id, orgMembers.userId))
      .where(eq(orgMembers.orgId, orgId))
      .orderBy(desc(orgMembers.createdAt)),
  ]);

  const members: AdminOrganizationMember[] = memberRows.map((m) => ({
    userId: m.userId,
    email: m.email,
    role: m.role,
    status: m.status,
    isOwner: m.userId === org.ownerUserId,
    joinedAt: m.joinedAt,
  }));

  return {
    id: org.id,
    name: org.name,
    slug: org.slug,
    brandName: org.brandName,
    createdAt: org.createdAt,
    owner: { userId: ownerUser.id, email: ownerUser.email },
    activeMemberCount,
    activity,
    members,
  };
}

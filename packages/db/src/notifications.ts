import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from './client';
import {
  notifications,
  orgMembers,
  organizations,
  users,
  type NotificationRow,
} from './schema';

export const BELL_NOTIFICATION_KINDS = [
  'member_joined',
  'member_left',
  'cap_reached',
  'lead_unclaimed',
  'lead_assigned',
  'lead_dormant_warning',
  'lead_matches_listing',
] as const;

export type BellNotificationKind = (typeof BELL_NOTIFICATION_KINDS)[number];
export const NOTIFICATION_KINDS = [...BELL_NOTIFICATION_KINDS] as const;
export type NotificationKind = BellNotificationKind;
export type CapNotificationKind = 'video' | 'message' | 'touchup';
export type Notification = NotificationRow;

export function capAlertDedupeKey(
  orgId: string,
  memberUserId: string,
  kind: CapNotificationKind,
  at: Date,
): string {
  const year = at.getUTCFullYear();
  const month = String(at.getUTCMonth() + 1).padStart(2, '0');
  return `org:${orgId}:member:${memberUserId}:kind:${kind}:month:${year}-${month}`;
}

export async function claimNotificationOnce(input: {
  userId: string;
  orgId?: string | null;
  kind: NotificationKind;
  data?: Record<string, unknown>;
  dedupeKey: string;
}): Promise<boolean> {
  const inserted = await db
    .insert(notifications)
    .values({
      userId: input.userId,
      orgId: input.orgId ?? null,
      kind: input.kind,
      data: input.data ?? {},
      dedupeKey: input.dedupeKey,
    })
    .onConflictDoNothing({
      target: [notifications.userId, notifications.dedupeKey],
      where: sql`${notifications.dedupeKey} IS NOT NULL`,
    })
    .returning({ id: notifications.id });
  return inserted.length > 0;
}

export async function createNotification(input: {
  userId: string;
  orgId?: string | null;
  kind: NotificationKind;
  data?: Record<string, unknown>;
  dedupeKey?: string | null;
}): Promise<void> {
  if (input.dedupeKey) {
    await claimNotificationOnce({
      userId: input.userId,
      orgId: input.orgId ?? null,
      kind: input.kind,
      data: input.data,
      dedupeKey: input.dedupeKey,
    });
    return;
  }
  await db.insert(notifications).values({
    userId: input.userId,
    orgId: input.orgId ?? null,
    kind: input.kind,
    data: input.data ?? {},
  });
}

export async function listNotifications(
  userId: string,
  limit = 20,
): Promise<Notification[]> {
  return db
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, userId),
        inArray(notifications.kind, [...BELL_NOTIFICATION_KINDS]),
      ),
    )
    .orderBy(desc(notifications.createdAt))
    .limit(limit);
}

export async function countUnreadNotifications(userId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, userId),
        isNull(notifications.readAt),
        inArray(notifications.kind, [...BELL_NOTIFICATION_KINDS]),
      ),
    );
  return row?.n ?? 0;
}

export async function markNotificationsRead(
  userId: string,
  ids?: string[],
): Promise<void> {
  if (ids && ids.length === 0) return;
  const scope = and(
    eq(notifications.userId, userId),
    isNull(notifications.readAt),
    inArray(notifications.kind, [...BELL_NOTIFICATION_KINDS]),
    ids ? inArray(notifications.id, ids) : undefined,
  );
  await db.update(notifications).set({ readAt: new Date() }).where(scope);
}

export async function notifyOrgOwner(
  orgId: string,
  kind: NotificationKind,
  data?: Record<string, unknown>,
  dedupeKey?: string | null,
): Promise<void> {
  try {
    const [org] = await db
      .select({ ownerUserId: organizations.ownerUserId })
      .from(organizations)
      .where(eq(organizations.id, orgId));
    if (!org) return;
    await createNotification({
      userId: org.ownerUserId,
      orgId,
      kind,
      data,
      dedupeKey,
    });
  } catch (err) {
    console.error('notifyOrgOwner failed', { orgId, kind, err });
  }
}

export async function notifyMemberCapReached(
  memberUserId: string,
  kind: CapNotificationKind,
  at: Date = new Date(),
): Promise<void> {
  try {
    const [membership] = await db
      .select({
        orgId: orgMembers.orgId,
        ownerUserId: organizations.ownerUserId,
        memberName: users.name,
        memberEmail: users.email,
      })
      .from(orgMembers)
      .innerJoin(organizations, eq(organizations.id, orgMembers.orgId))
      .innerJoin(users, eq(users.id, orgMembers.userId))
      .where(
        and(
          eq(orgMembers.userId, memberUserId),
          eq(orgMembers.status, 'active'),
        ),
      )
      .limit(1);
    if (!membership) return;
    if (membership.ownerUserId === memberUserId) return;

    const name = membership.memberName?.trim() || membership.memberEmail;
    const dedupeKey = capAlertDedupeKey(
      membership.orgId,
      memberUserId,
      kind,
      at,
    );
    await createNotification({
      userId: membership.ownerUserId,
      orgId: membership.orgId,
      kind: 'cap_reached',
      data: { name, kind },
      dedupeKey,
    });
  } catch (err) {
    console.error('notifyMemberCapReached failed', {
      memberUserId,
      kind,
      err,
    });
  }
}

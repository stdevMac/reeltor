import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../src/client';
import {
  dataCleanupJobs,
  notifications,
  organizations,
  orgInvitations,
  orgMembers,
  users,
} from '../src/schema';
import { listNotifications } from '../src/notifications';
import * as publicDbApi from '../src/index';
import {
  InvitationError,
  OrgError,
  acceptInvitation,
  acceptMostRecentPendingInvitationByEmail,
  changeMemberRole,
  countActiveMembers,
  createOrganization,
  getOrgContext,
  getOwnedOrganization,
  inviteToOrganization,
  unsafeLeaveOrganizationForTests as leaveOrganization,
  listMembers,
  listMembershipsForUser,
  listPendingInvitations,
  unsafeRemoveMemberForTests as removeMember,
  resolveMemberUserIds,
  revokeInvitation,
  setActiveOrg,
  setMemberCaps,
} from '../src/org';

async function seedUser(email?: string): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({
      email: email ?? `${Math.random().toString(36).slice(2)}@test.local`,
    })
    .returning();
  if (!u) throw new Error('seed failed');
  return u.id;
}

/** FK-safe cleanup for the org layer. Ledger first: credit_ledger.org_id is
 *  ON DELETE RESTRICT, so org-scoped rows (ours or a previous file's leftovers)
 *  must go before organizations/users can. */
async function wipe(): Promise<void> {
  await db.delete(notifications);
  await db.delete(dataCleanupJobs);
  await db.delete(orgInvitations);
  await db.delete(orgMembers);
  await db.update(users).set({ activeOrgId: null });
  await db.delete(organizations);
  await db.delete(users);
}

async function invitationStatus(id: string): Promise<string | undefined> {
  const [row] = await db
    .select({ status: orgInvitations.status })
    .from(orgInvitations)
    .where(eq(orgInvitations.id, id));
  return row?.status;
}

async function seatReconcileJobsForOrg(orgId: string): Promise<number> {
  const rows = await db
    .select({ id: dataCleanupJobs.id, payload: dataCleanupJobs.payload })
    .from(dataCleanupJobs)
    .where(eq(dataCleanupJobs.kind, 'seat_reconcile'));
  return rows.filter((row) => {
    const payload = row.payload as { orgId?: string } | null;
    return payload?.orgId === orgId;
  }).length;
}

async function waitUntilBlockedBy(blockerPid: number): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const rows = await db.execute<{ pid: number }>(sql`
      SELECT pid
      FROM pg_stat_activity
      WHERE ${blockerPid} = ANY(pg_blocking_pids(pid))
    `);
    if (rows.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(
    `timed out waiting for a session blocked by pid ${blockerPid}`,
  );
}

async function waitForBlockedChain(rootBlockerPid: number): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const rows = await db.execute<{
      first_pid: number;
      second_pid: number;
    }>(sql`
      SELECT first_waiter.pid AS first_pid, second_waiter.pid AS second_pid
      FROM pg_stat_activity first_waiter
      JOIN pg_stat_activity second_waiter
        ON first_waiter.pid = ANY(pg_blocking_pids(second_waiter.pid))
      WHERE ${rootBlockerPid} = ANY(pg_blocking_pids(first_waiter.pid))
    `);
    if (rows.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(
    `timed out waiting for a two-session lock chain behind pid ${rootBlockerPid}`,
  );
}

describe('organizations', () => {
  it('does not expose unsafe membership-removal helpers on the production package API', () => {
    expect('unsafeRemoveMemberForTests' in publicDbApi).toBe(false);
    expect('unsafeLeaveOrganizationForTests' in publicDbApi).toBe(false);
  });
  beforeEach(wipe);

  describe('createOrganization', () => {
    it('creates the org, a manager membership, and sets the owner active org', async () => {
      const ownerId = await seedUser();
      const { org, membership } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Recoleta Realty',
      });

      expect(org.name).toBe('Recoleta Realty');
      expect(org.slug).toMatch(/^[a-z0-9][a-z0-9-]*$/);
      expect(org.ownerUserId).toBe(ownerId);

      expect(membership.role).toBe('manager');
      expect(membership.status).toBe('active');

      const [u] = await db.select().from(users).where(eq(users.id, ownerId));
      expect(u?.activeOrgId).toBe(org.id);
    });

    it('derives a unique slug when names collide', async () => {
      const a = await seedUser();
      const b = await seedUser();
      const { org: orgA } = await createOrganization({
        ownerUserId: a,
        name: 'Realty',
      });
      const { org: orgB } = await createOrganization({
        ownerUserId: b,
        name: 'Realty',
      });
      expect(orgA.slug).not.toBe(orgB.slug);
    });

    it('enforces one owned org per user (unique owner)', async () => {
      const ownerId = await seedUser();
      await createOrganization({ ownerUserId: ownerId, name: 'First' });
      // Fails FAST as a typed OrgError (constraint-name inspection) — not by
      // burning slug retries on an unretriable owner-unique violation.
      await expect(
        createOrganization({ ownerUserId: ownerId, name: 'Second' }),
      ).rejects.toMatchObject({ name: 'OrgError', code: 'already_owns_org' });
    });
  });

  describe('getOwnedOrganization', () => {
    it('returns the org a user owns, null otherwise', async () => {
      const ownerId = await seedUser();
      const otherId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Owned',
      });
      expect((await getOwnedOrganization(ownerId))?.id).toBe(org.id);
      expect(await getOwnedOrganization(otherId)).toBeNull();
    });
  });

  describe('resolveMemberUserIds', () => {
    it('returns just the user when they have no active org (solo)', async () => {
      const soloId = await seedUser();
      expect(await resolveMemberUserIds(soloId)).toEqual([soloId]);
    });

    it('returns all active members of the active org', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const agentId = await seedUser();
      await db
        .insert(orgMembers)
        .values({ orgId: org.id, userId: agentId, role: 'agent' });
      await db
        .update(users)
        .set({ activeOrgId: org.id })
        .where(eq(users.id, agentId));

      const ids = await resolveMemberUserIds(ownerId);
      expect(ids.sort()).toEqual([ownerId, agentId].sort());
    });

    it('excludes removed members from the set', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const goneId = await seedUser();
      await db.insert(orgMembers).values({
        orgId: org.id,
        userId: goneId,
        role: 'agent',
        status: 'removed',
      });
      await db
        .update(users)
        .set({ activeOrgId: org.id })
        .where(eq(users.id, goneId));
      expect(await resolveMemberUserIds(ownerId)).toEqual([ownerId]);
    });

    // REGRESSION (review fix): a dangling active_org_id (no ACTIVE membership)
    // must fall back to just [userId] — mirroring getOrgContext — instead of
    // exposing the org's roster to a non-member.
    it('falls back to [userId] on a dangling active_org_id', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const outsiderId = await seedUser();
      // Pointer set with NO org_members row at all.
      await db
        .update(users)
        .set({ activeOrgId: org.id })
        .where(eq(users.id, outsiderId));
      expect(await resolveMemberUserIds(outsiderId)).toEqual([outsiderId]);

      // Same for a REMOVED membership (soft-removed member with a stale pointer).
      const removedId = await seedUser();
      await db.insert(orgMembers).values({
        orgId: org.id,
        userId: removedId,
        role: 'agent',
        status: 'removed',
      });
      await db
        .update(users)
        .set({ activeOrgId: org.id })
        .where(eq(users.id, removedId));
      expect(await resolveMemberUserIds(removedId)).toEqual([removedId]);
    });
  });

  describe('getOrgContext', () => {
    it('returns null for a solo user', async () => {
      const soloId = await seedUser();
      expect(await getOrgContext(soloId)).toBeNull();
    });

    it('returns role and member ids for a member', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const ctx = await getOrgContext(ownerId);
      expect(ctx?.org.id).toBe(org.id);
      expect(ctx?.role).toBe('manager');
      expect(ctx?.memberUserIds).toEqual([ownerId]);
      expect(ctx?.isSolo).toBe(true);
    });
  });

  describe('invitations', () => {
    it('invites by email and accepting joins the org + switches active org', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });

      const invite = await inviteToOrganization({
        orgId: org.id,
        email: 'newagent@test.local',
        role: 'agent',
        invitedByUserId: ownerId,
      });
      expect(invite.status).toBe('pending');
      expect(invite.token).toBeTruthy();

      const agentId = await seedUser('newagent@test.local');
      const membership = await acceptInvitation({
        token: invite.token,
        userId: agentId,
      });
      expect(membership.role).toBe('agent');
      expect(membership.orgId).toBe(org.id);

      const [u] = await db.select().from(users).where(eq(users.id, agentId));
      expect(u?.activeOrgId).toBe(org.id);

      const [refreshed] = await db
        .select()
        .from(orgInvitations)
        .where(eq(orgInvitations.id, invite.id));
      expect(refreshed?.status).toBe('accepted');

      // The owner gets a best-effort member_joined notification with the
      // joiner's resolved display name (falls back to email here, no profile).
      const ownerNotifications = await listNotifications(ownerId);
      expect(ownerNotifications).toHaveLength(1);
      expect(ownerNotifications[0]?.kind).toBe('member_joined');
      expect(ownerNotifications[0]?.orgId).toBe(org.id);
      expect((ownerNotifications[0]?.data as { name?: string }).name).toBe(
        'newagent@test.local',
      );
      // The joiner themselves gets nothing (owners notify owners, not joiners).
      expect(await listNotifications(agentId)).toHaveLength(0);
    });

    it('rejects accepting with a wrong/unknown token', async () => {
      const agentId = await seedUser();
      await expect(
        acceptInvitation({ token: 'does-not-exist', userId: agentId }),
      ).rejects.toThrow();
    });

    it('rejects accepting when the email does not match the invite', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const invite = await inviteToOrganization({
        orgId: org.id,
        email: 'invited@test.local',
        invitedByUserId: ownerId,
      });
      const wrongId = await seedUser('someone.else@test.local');
      await expect(
        acceptInvitation({ token: invite.token, userId: wrongId }),
      ).rejects.toThrow(InvitationError);
    });

    it('refuses to let an owner join another team', async () => {
      const ownerAId = await seedUser('owner.a@test.local');
      await createOrganization({ ownerUserId: ownerAId, name: 'Team A' });
      const ownerBId = await seedUser();
      const { org: orgB } = await createOrganization({
        ownerUserId: ownerBId,
        name: 'Team B',
      });
      const invite = await inviteToOrganization({
        orgId: orgB.id,
        email: 'owner.a@test.local',
        invitedByUserId: ownerBId,
      });
      await expect(
        acceptInvitation({ token: invite.token, userId: ownerAId }),
      ).rejects.toThrow(/owners cannot join/i);
    });

    it('dedupes: re-inviting the same email refreshes the pending row (no duplicate)', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const first = await inviteToOrganization({
        orgId: org.id,
        email: 'DUPE@test.local',
        role: 'agent',
        invitedByUserId: ownerId,
      });
      const second = await inviteToOrganization({
        orgId: org.id,
        email: 'dupe@test.local', // lowercased match
        role: 'viewer',
        invitedByUserId: ownerId,
      });
      // Same row id, refreshed role + token.
      expect(second.id).toBe(first.id);
      expect(second.role).toBe('viewer');
      expect(second.token).not.toBe(first.token);
      const pending = await listPendingInvitations(org.id);
      expect(pending).toHaveLength(1);
    });

    it('survives identical invites sent at the same moment (double click)', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({ ownerUserId: ownerId, name: 'Team' });
      const invites = await Promise.all(
        Array.from({ length: 6 }, () =>
          inviteToOrganization({
            orgId: org.id,
            email: 'race@test.local',
            role: 'agent',
            invitedByUserId: ownerId,
          }),
        ),
      );
      expect(new Set(invites.map((i) => i.id)).size).toBe(1);
      expect(await listPendingInvitations(org.id)).toHaveLength(1);
    });

    it('accepts the MOST RECENT pending invite for a brand-new user (auto-join)', async () => {
      const ownerAId = await seedUser();
      const { org: orgA } = await createOrganization({
        ownerUserId: ownerAId,
        name: 'Team A',
      });
      const ownerBId = await seedUser();
      const { org: orgB } = await createOrganization({
        ownerUserId: ownerBId,
        name: 'Team B',
      });
      const email = 'invitee@test.local';
      await inviteToOrganization({
        orgId: orgA.id,
        email,
        invitedByUserId: ownerAId,
      });
      // small gap so createdAt strictly orders B after A
      await new Promise((r) => setTimeout(r, 10));
      await inviteToOrganization({
        orgId: orgB.id,
        email,
        invitedByUserId: ownerBId,
      });

      const newUserId = await seedUser(email);
      const membership = await acceptMostRecentPendingInvitationByEmail({
        email,
        userId: newUserId,
      });
      expect(membership?.orgId).toBe(orgB.id);
      const [u] = await db.select().from(users).where(eq(users.id, newUserId));
      expect(u?.activeOrgId).toBe(orgB.id);
    });

    it('skips expired invites and flips them to expired', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const email = 'expired@test.local';
      const invite = await inviteToOrganization({
        orgId: org.id,
        email,
        invitedByUserId: ownerId,
      });
      // force-expire
      await db
        .update(orgInvitations)
        .set({ expiresAt: new Date(Date.now() - 60_000) })
        .where(eq(orgInvitations.id, invite.id));

      const userId = await seedUser(email);
      const result = await acceptMostRecentPendingInvitationByEmail({
        email,
        userId,
      });
      expect(result).toBeNull();
      const [row] = await db
        .select()
        .from(orgInvitations)
        .where(eq(orgInvitations.id, invite.id));
      expect(row?.status).toBe('expired');
    });

    it('acceptInvitation rejects an expired token (no membership created)', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const email = 'exp2@test.local';
      const invite = await inviteToOrganization({
        orgId: org.id,
        email,
        invitedByUserId: ownerId,
      });
      await db
        .update(orgInvitations)
        .set({ expiresAt: new Date(Date.now() - 60_000) })
        .where(eq(orgInvitations.id, invite.id));
      const userId = await seedUser(email);
      // INV-03: expired status commits before the typed error is thrown.
      await expect(
        acceptInvitation({ token: invite.token, userId }),
      ).rejects.toMatchObject({ code: 'invitation_expired' });
      expect(await invitationStatus(invite.id)).toBe('expired');
      const members = await db
        .select()
        .from(orgMembers)
        .where(eq(orgMembers.userId, userId));
      expect(members).toHaveLength(0);
      // Failed accept must not enqueue seat reconciliation.
      expect(await seatReconcileJobsForOrg(org.id)).toBe(0);
    });

    // REGRESSION: past-due pending rows (never accepted) must not linger in the
    // UI forever — listing filters on expires_at in addition to status.
    it('listPendingInvitations omits invites whose expiry has passed', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const fresh = await inviteToOrganization({
        orgId: org.id,
        email: 'fresh@test.local',
        invitedByUserId: ownerId,
      });
      const stale = await inviteToOrganization({
        orgId: org.id,
        email: 'stale@test.local',
        invitedByUserId: ownerId,
      });
      await db
        .update(orgInvitations)
        .set({ expiresAt: new Date(Date.now() - 60_000) })
        .where(eq(orgInvitations.id, stale.id));

      const pending = await listPendingInvitations(org.id);
      expect(pending.map((i) => i.id)).toEqual([fresh.id]);
    });

    it('revokeInvitation flips a pending invite to revoked', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const invite = await inviteToOrganization({
        orgId: org.id,
        email: 'revoke@test.local',
        invitedByUserId: ownerId,
      });
      const revoked = await revokeInvitation({
        orgId: org.id,
        invitationId: invite.id,
      });
      expect(revoked.ok).toBe(true);
      expect(await listPendingInvitations(org.id)).toHaveLength(0);
    });

    it('accept commits membership and accepted status without Stripe seat_reconcile jobs', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const email = 'seat.outbox@test.local';
      const invite = await inviteToOrganization({
        orgId: org.id,
        email,
        invitedByUserId: ownerId,
      });
      const userId = await seedUser(email);
      expect(await seatReconcileJobsForOrg(org.id)).toBe(0);
      await acceptInvitation({ token: invite.token, userId });
      expect(await seatReconcileJobsForOrg(org.id)).toBe(0);
      expect(await invitationStatus(invite.id)).toBe('accepted');
    });

    describe('invitation transitions are database-atomic (INV-01, INV-03)', () => {
      it('allows exactly one of accept and revoke to win', async () => {
        const ownerId = await seedUser();
        const { org } = await createOrganization({
          ownerUserId: ownerId,
          name: 'Race Team',
        });
        const email = 'race.accept.revoke@test.local';
        const invite = await inviteToOrganization({
          orgId: org.id,
          email,
          invitedByUserId: ownerId,
        });
        const userId = await seedUser(email);

        // Barrier: hold FOR UPDATE on the invitation so accept + revoke queue,
        // then release and prove exactly one terminal transition commits.
        let releaseBarrier!: () => void;
        const barrierHeld = new Promise<void>((resolve) => {
          releaseBarrier = resolve;
        });
        let blockerPid = 0;
        const fence = db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT id FROM org_invitations WHERE id = ${invite.id}::uuid FOR UPDATE`,
          );
          const pidRows = await tx.execute<{ pid: number }>(
            sql`SELECT pg_backend_pid() AS pid`,
          );
          blockerPid = Number(pidRows[0]?.pid);
          await barrierHeld;
        });

        const deadline = Date.now() + 5_000;
        while (blockerPid === 0 && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 10));
        }
        if (blockerPid === 0) throw new Error('barrier never acquired lock');

        const acceptP = acceptInvitation({ token: invite.token, userId })
          .then((membership) => ({ ok: true as const, membership }))
          .catch((err: unknown) => ({
            ok: false as const,
            err,
          }));
        const revokeP = revokeInvitation({
          orgId: org.id,
          invitationId: invite.id,
        }).then((r) => ({ ok: r.ok, reason: r.ok ? undefined : r.reason }));

        await waitUntilBlockedBy(blockerPid);
        // Give the second waiter a moment to also queue behind the barrier.
        await new Promise((r) => setTimeout(r, 50));
        releaseBarrier();

        const [accepted, revoked] = await Promise.all([acceptP, revokeP]);
        await fence;

        expect([accepted.ok, revoked.ok].filter(Boolean)).toHaveLength(1);
        expect(await invitationStatus(invite.id)).toMatch(/^(accepted|revoked)$/);
        if (accepted.ok) {
          expect(await seatReconcileJobsForOrg(org.id)).toBe(0);
          const members = await db
            .select()
            .from(orgMembers)
            .where(
              and(
                eq(orgMembers.orgId, org.id),
                eq(orgMembers.userId, userId),
                eq(orgMembers.status, 'active'),
              ),
            );
          expect(members).toHaveLength(1);
        } else {
          expect(await seatReconcileJobsForOrg(org.id)).toBe(0);
          const members = await db
            .select()
            .from(orgMembers)
            .where(
              and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, userId)),
            );
          expect(members).toHaveLength(0);
        }
      });

      it('rejects the old token after resend changes role', async () => {
        const ownerId = await seedUser();
        const { org } = await createOrganization({
          ownerUserId: ownerId,
          name: 'Resend Team',
        });
        const email = 'resend.role@test.local';
        const invite = await inviteToOrganization({
          orgId: org.id,
          email,
          role: 'viewer',
          invitedByUserId: ownerId,
        });
        const userId = await seedUser(email);
        const refreshed = await inviteToOrganization({
          orgId: org.id,
          email,
          role: 'agent',
          invitedByUserId: ownerId,
        });
        expect(refreshed.id).toBe(invite.id);
        expect(refreshed.token).not.toBe(invite.token);
        expect(refreshed.role).toBe('agent');

        await expect(
          acceptInvitation({ token: invite.token, userId }),
        ).rejects.toMatchObject({ code: 'invitation_not_found' });
        const membership = await acceptInvitation({
          token: refreshed.token,
          userId,
        });
        expect(membership.role).toBe('agent');
        expect(await invitationStatus(invite.id)).toBe('accepted');
      });

      it('commits expired status before returning the typed error', async () => {
        const ownerId = await seedUser();
        const { org } = await createOrganization({
          ownerUserId: ownerId,
          name: 'Expire Team',
        });
        const email = 'expire.typed@test.local';
        const expired = await inviteToOrganization({
          orgId: org.id,
          email,
          invitedByUserId: ownerId,
        });
        await db
          .update(orgInvitations)
          .set({ expiresAt: new Date(Date.now() - 60_000) })
          .where(eq(orgInvitations.id, expired.id));
        const userId = await seedUser(email);

        await expect(
          acceptInvitation({ token: expired.token, userId }),
        ).rejects.toMatchObject({ code: 'invitation_expired' });
        expect(await invitationStatus(expired.id)).toBe('expired');
      });

      it('concurrent accept of the same invitation is single-winner', async () => {
        const ownerId = await seedUser();
        const { org } = await createOrganization({
          ownerUserId: ownerId,
          name: 'Double Click Team',
        });
        const email = 'double.click@test.local';
        const invite = await inviteToOrganization({
          orgId: org.id,
          email,
          invitedByUserId: ownerId,
        });
        const userId = await seedUser(email);

        const results = await Promise.allSettled([
          acceptInvitation({ token: invite.token, userId }),
          acceptInvitation({ token: invite.token, userId }),
        ]);
        const fulfilled = results.filter((r) => r.status === 'fulfilled');
        expect(fulfilled.length).toBeGreaterThanOrEqual(1);
        // Both may succeed via typed idempotent replay, but membership is one row.
        const members = await db
          .select()
          .from(orgMembers)
          .where(
            and(
              eq(orgMembers.orgId, org.id),
              eq(orgMembers.userId, userId),
              eq(orgMembers.status, 'active'),
            ),
          );
        expect(members).toHaveLength(1);
        expect(await invitationStatus(invite.id)).toBe('accepted');
        // No Stripe seat_reconcile jobs in OSS.
        expect(await seatReconcileJobsForOrg(org.id)).toBe(0);
      });

      it('email matching is case-normalized', async () => {
        const ownerId = await seedUser();
        const { org } = await createOrganization({
          ownerUserId: ownerId,
          name: 'Case Team',
        });
        const invite = await inviteToOrganization({
          orgId: org.id,
          email: 'Case.User@Test.Local',
          invitedByUserId: ownerId,
        });
        expect(invite.email).toBe('case.user@test.local');
        const userId = await seedUser('CASE.user@test.local');
        const membership = await acceptInvitation({
          token: invite.token,
          userId,
        });
        expect(membership.orgId).toBe(org.id);
        const [u] = await db
          .select({ activeOrgId: users.activeOrgId })
          .from(users)
          .where(eq(users.id, userId));
        expect(u?.activeOrgId).toBe(org.id);
      });
    });
  });

  describe('member management', () => {
    it('lists members with their roles', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const agentId = await seedUser();
      await db
        .insert(orgMembers)
        .values({ orgId: org.id, userId: agentId, role: 'agent' });

      const members = await listMembers(org.id);
      expect(members).toHaveLength(2);
      expect(members.find((m) => m.userId === ownerId)?.role).toBe('manager');
      expect(members.find((m) => m.userId === agentId)?.role).toBe('agent');
    });

    it('countActiveMembers counts only active rows', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const agentId = await seedUser();
      await db
        .insert(orgMembers)
        .values({ orgId: org.id, userId: agentId, role: 'agent' });
      const goneId = await seedUser();
      await db.insert(orgMembers).values({
        orgId: org.id,
        userId: goneId,
        role: 'agent',
        status: 'removed',
      });
      expect(await countActiveMembers(org.id)).toBe(2);
    });

    it('changes a member role', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const agentId = await seedUser();
      await db
        .insert(orgMembers)
        .values({ orgId: org.id, userId: agentId, role: 'agent' });

      await changeMemberRole({
        orgId: org.id,
        userId: agentId,
        role: 'viewer',
        actorUserId: ownerId,
      });
      const members = await listMembers(org.id);
      expect(members.find((m) => m.userId === agentId)?.role).toBe('viewer');
    });

    it("refuses to change the owner's role", async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      await expect(
        changeMemberRole({ orgId: org.id, userId: ownerId, role: 'viewer', actorUserId: ownerId }),
      ).rejects.toThrow(OrgError);
    });

    it('sets per-agent caps', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const agentId = await seedUser();
      await db
        .insert(orgMembers)
        .values({ orgId: org.id, userId: agentId, role: 'agent' });

      await setMemberCaps({
        orgId: org.id,
        userId: agentId,
        caps: { video: 5, message: 200, touchup: 10 },
        actorUserId: ownerId,
      });
      const members = await listMembers(org.id);
      const agent = members.find((m) => m.userId === agentId);
      expect(agent?.monthlyVideoCap).toBe(5);
      expect(agent?.monthlyMessageCap).toBe(200);
      expect(agent?.monthlyTouchupCap).toBe(10);
    });

    it('removing a member drops them from the pool and clears their active org', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const agentId = await seedUser();
      await db
        .insert(orgMembers)
        .values({ orgId: org.id, userId: agentId, role: 'agent' });
      await db
        .update(users)
        .set({ activeOrgId: org.id })
        .where(eq(users.id, agentId));

      await removeMember({ orgId: org.id, userId: agentId });

      expect(await resolveMemberUserIds(ownerId)).toEqual([ownerId]);
      const [u] = await db.select().from(users).where(eq(users.id, agentId));
      expect(u?.activeOrgId).toBeNull();
    });

    it('refuses to remove the owner', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      await expect(
        removeMember({ orgId: org.id, userId: ownerId }),
      ).rejects.toThrow(OrgError);
    });
  });

  describe('setActiveOrg', () => {
    it('lets a member switch Personal <-> an org they belong to', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const agentId = await seedUser();
      await db
        .insert(orgMembers)
        .values({ orgId: org.id, userId: agentId, role: 'agent' });

      await setActiveOrg({ userId: agentId, orgId: org.id });
      let [u] = await db.select().from(users).where(eq(users.id, agentId));
      expect(u?.activeOrgId).toBe(org.id);

      await setActiveOrg({ userId: agentId, orgId: null });
      [u] = await db.select().from(users).where(eq(users.id, agentId));
      expect(u?.activeOrgId).toBeNull();
    });

    it('refuses to let a member switch to an org they are not a member of', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const outsiderId = await seedUser();
      await expect(
        setActiveOrg({ userId: outsiderId, orgId: org.id }),
      ).rejects.toThrow(OrgError);
    });

    it('pins an owner to their own org (cannot switch to Personal)', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      await expect(
        setActiveOrg({ userId: ownerId, orgId: null }),
      ).rejects.toThrow(/owners cannot switch/i);
      const [u] = await db.select().from(users).where(eq(users.id, ownerId));
      expect(u?.activeOrgId).toBe(org.id);
    });

    it.each([
      ['manager removal', removeMember],
      ['self-service leave', leaveOrganization],
    ])(
      'cannot restore a removed org after concurrent %s',
      async (_name, removeMembership) => {
        const ownerId = await seedUser();
        const { org } = await createOrganization({
          ownerUserId: ownerId,
          name: 'Atomic Switch Team',
        });
        const memberId = await seedUser();
        await db
          .insert(orgMembers)
          .values({ orgId: org.id, userId: memberId, role: 'agent' });
        await db
          .update(users)
          .set({ activeOrgId: org.id })
          .where(eq(users.id, memberId));

        let releaseMembershipLock!: () => void;
        const membershipMayUnlock = new Promise<void>((resolve) => {
          releaseMembershipLock = resolve;
        });
        let reportBlockerPid!: (pid: number) => void;
        const membershipLocked = new Promise<number>((resolve) => {
          reportBlockerPid = resolve;
        });

        const membershipFence = db.transaction(async (tx) => {
          const rows = await tx.execute<{ pid: number }>(
            sql`SELECT pg_backend_pid() AS pid`,
          );
          const pid = rows[0]?.pid;
          if (!pid) throw new Error('failed to resolve fence transaction pid');
          await tx
            .select({ id: orgMembers.id })
            .from(orgMembers)
            .where(
              and(
                eq(orgMembers.orgId, org.id),
                eq(orgMembers.userId, memberId),
              ),
            )
            .for('update');
          reportBlockerPid(pid);
          await membershipMayUnlock;
        });

        const blockerPid = await membershipLocked;
        const removal = removeMembership({
          orgId: org.id,
          userId: memberId,
        });
        await waitUntilBlockedBy(blockerPid);

        // The removal owns the user row while waiting on the membership row.
        // A non-atomic switch validates the old membership, then queues its
        // users update behind removal and restores the dangling pointer.
        const workspaceSwitch = setActiveOrg({
          userId: memberId,
          orgId: org.id,
        });
        await waitForBlockedChain(blockerPid);
        releaseMembershipLock();

        const [removalResult, switchResult] = await Promise.allSettled([
          removal,
          workspaceSwitch,
        ]);
        await membershipFence;

        expect(removalResult.status).toBe('fulfilled');
        expect(switchResult).toMatchObject({
          status: 'rejected',
          reason: { name: 'OrgError', code: 'not_a_member' },
        });

        const [member, user] = await Promise.all([
          db
            .select({ status: orgMembers.status })
            .from(orgMembers)
            .where(
              and(
                eq(orgMembers.orgId, org.id),
                eq(orgMembers.userId, memberId),
              ),
            )
            .then((rows) => rows[0]),
          db
            .select({ activeOrgId: users.activeOrgId })
            .from(users)
            .where(eq(users.id, memberId))
            .then((rows) => rows[0]),
        ]);
        expect(member?.status).toBe('removed');
        expect(user?.activeOrgId).toBeNull();
      },
    );
  });

  describe('listMembershipsForUser', () => {
    it('lists orgs the user is an active member of', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const memberships = await listMembershipsForUser(ownerId);
      expect(memberships).toHaveLength(1);
      expect(memberships[0]?.org.id).toBe(org.id);
      expect(memberships[0]?.role).toBe('manager');
    });
  });

  describe('single-team membership (v1 policy)', () => {
    it('rejects accepting an invite to a SECOND team (already_in_team); same-org re-accept stays OK', async () => {
      const ownerAId = await seedUser();
      const { org: orgA } = await createOrganization({
        ownerUserId: ownerAId,
        name: 'Team A',
      });
      const email = 'double.agent@test.local';
      const agentId = await seedUser(email);
      const invA = await inviteToOrganization({
        orgId: orgA.id,
        email,
        invitedByUserId: ownerAId,
      });
      await acceptInvitation({ token: invA.token, userId: agentId });

      const ownerBId = await seedUser();
      const { org: orgB } = await createOrganization({
        ownerUserId: ownerBId,
        name: 'Team B',
      });
      const invB = await inviteToOrganization({
        orgId: orgB.id,
        email,
        invitedByUserId: ownerBId,
      });
      await expect(
        acceptInvitation({ token: invB.token, userId: agentId }),
      ).rejects.toMatchObject({ code: 'already_in_team' });
      expect(await countActiveMembers(orgB.id)).toBe(1); // owner only

      // Idempotent re-accept into the SAME org still works.
      const reInvite = await inviteToOrganization({
        orgId: orgA.id,
        email,
        invitedByUserId: ownerAId,
      });
      const membership = await acceptInvitation({
        token: reInvite.token,
        userId: agentId,
      });
      expect(membership.orgId).toBe(orgA.id);
      expect(await countActiveMembers(orgA.id)).toBe(2); // unchanged
    });

    it('rejects creating a team while an active member elsewhere (already_in_team)', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const memberId = await seedUser();
      await db
        .insert(orgMembers)
        .values({ orgId: org.id, userId: memberId, role: 'agent' });

      await expect(
        createOrganization({ ownerUserId: memberId, name: 'Splinter Realty' }),
      ).rejects.toMatchObject({ code: 'already_in_team' });
      expect(await getOwnedOrganization(memberId)).toBeNull();
    });
  });

  // FIX 4: the partial unique index org_members_one_active_per_user is the DB
  // backstop for the create-vs-join TOCTOU. The app pre-checks above run BEFORE
  // their write, so a concurrent invite-accept can slip a user into a second
  // active membership between check and insert. The index makes the losing
  // write fail with 23505; org.ts maps it to the same 'already_in_team' error.
  describe('single-active-membership DB backstop (partial unique index, FIX 4)', () => {
    it('rejects a raw second ACTIVE membership across orgs with 23505 on the named index', async () => {
      const ownerA = await seedUser();
      const { org: orgA } = await createOrganization({
        ownerUserId: ownerA,
        name: 'Backstop A',
      });
      const ownerB = await seedUser();
      const { org: orgB } = await createOrganization({
        ownerUserId: ownerB,
        name: 'Backstop B',
      });

      const member = await seedUser();
      await db.insert(orgMembers).values({
        orgId: orgA.id,
        userId: member,
        role: 'agent',
        status: 'active',
      });

      // Raw insert bypasses org.ts's guards — this is exactly the write the
      // TOCTOU race would attempt. The index must reject it.
      let caught: unknown;
      try {
        await db.insert(orgMembers).values({
          orgId: orgB.id,
          userId: member,
          role: 'agent',
          status: 'active',
        });
      } catch (err) {
        caught = err;
      }
      const pg = caught as
        | {
            code?: string;
            constraint_name?: string;
            cause?: { code?: string; constraint_name?: string };
          }
        | undefined;
      expect(pg?.code ?? pg?.cause?.code).toBe('23505');
      expect(pg?.constraint_name ?? pg?.cause?.constraint_name).toBe(
        'org_members_one_active_per_user',
      );

      // The pool/org is untouched by the rejected write.
      expect(await countActiveMembers(orgB.id)).toBe(1); // owner only
    });

    it('allows multiple REMOVED rows for the same user across orgs (partial WHERE status=active)', async () => {
      const ownerA = await seedUser();
      const { org: orgA } = await createOrganization({
        ownerUserId: ownerA,
        name: 'Removed A',
      });
      const ownerB = await seedUser();
      const { org: orgB } = await createOrganization({
        ownerUserId: ownerB,
        name: 'Removed B',
      });

      const member = await seedUser();
      // A left-then-left-again history: two removed rows for one user must not
      // collide, because the index only constrains status='active'.
      await db.insert(orgMembers).values({
        orgId: orgA.id,
        userId: member,
        role: 'agent',
        status: 'removed',
      });
      await expect(
        db.insert(orgMembers).values({
          orgId: orgB.id,
          userId: member,
          role: 'agent',
          status: 'removed',
        }),
      ).resolves.toBeDefined();

      const rows = await db
        .select()
        .from(orgMembers)
        .where(eq(orgMembers.userId, member));
      expect(rows).toHaveLength(2);
      expect(rows.every((r) => r.status === 'removed')).toBe(true);
    });

    it('lets a member leave one team and join another (the partial index preserves the real lifecycle)', async () => {
      const ownerA = await seedUser();
      const { org: orgA } = await createOrganization({
        ownerUserId: ownerA,
        name: 'Lifecycle A',
      });
      const email = 'mover@test.local';
      const member = await seedUser(email);
      const invA = await inviteToOrganization({
        orgId: orgA.id,
        email,
        invitedByUserId: ownerA,
      });
      await acceptInvitation({ token: invA.token, userId: member });
      expect(await countActiveMembers(orgA.id)).toBe(2);

      await leaveOrganization({ orgId: orgA.id, userId: member });
      expect(await countActiveMembers(orgA.id)).toBe(1); // owner only

      // Now free to join a different team — the index left the removed row alone.
      const ownerB = await seedUser();
      const { org: orgB } = await createOrganization({
        ownerUserId: ownerB,
        name: 'Lifecycle B',
      });
      const invB = await inviteToOrganization({
        orgId: orgB.id,
        email,
        invitedByUserId: ownerB,
      });
      const membership = await acceptInvitation({
        token: invB.token,
        userId: member,
      });
      expect(membership.orgId).toBe(orgB.id);
      expect(await countActiveMembers(orgB.id)).toBe(2);
    });
  });

  describe('leaveOrganization', () => {
    it('lets a member self-leave: soft-removed, active org cleared, roster shrinks', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const memberId = await seedUser();
      await db
        .insert(orgMembers)
        .values({ orgId: org.id, userId: memberId, role: 'agent' });
      await db
        .update(users)
        .set({ activeOrgId: org.id })
        .where(eq(users.id, memberId));

      await leaveOrganization({ orgId: org.id, userId: memberId });

      const [m] = await db
        .select()
        .from(orgMembers)
        .where(eq(orgMembers.userId, memberId));
      expect(m?.status).toBe('removed');
      const [u] = await db.select().from(users).where(eq(users.id, memberId));
      expect(u?.activeOrgId).toBeNull();
      expect(await countActiveMembers(org.id)).toBe(1); // owner only
    });

    it('blocks the owner from leaving (owner_cannot_leave)', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      await expect(
        leaveOrganization({ orgId: org.id, userId: ownerId }),
      ).rejects.toMatchObject({ code: 'owner_cannot_leave' });
      expect(await countActiveMembers(org.id)).toBe(1);
    });

    it('errors for a non-member (not_a_member)', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const strangerId = await seedUser();
      await expect(
        leaveOrganization({ orgId: org.id, userId: strangerId }),
      ).rejects.toMatchObject({ code: 'not_a_member' });
    });

    it.each([
      ['leaveOrganization', leaveOrganization],
      ['removeMember', removeMember],
    ])(
      '%s uses user -> membership lock order alongside concurrent import authorization',
      async (_name, mutateMembership) => {
        const ownerId = await seedUser();
        const { org } = await createOrganization({
          ownerUserId: ownerId,
          name: 'Lock Order Team',
        });
        const memberId = await seedUser();
        await db
          .insert(orgMembers)
          .values({ orgId: org.id, userId: memberId, role: 'agent' });
        await db
          .update(users)
          .set({ activeOrgId: org.id })
          .where(eq(users.id, memberId));

        let releaseImport!: () => void;
        const importMayContinue = new Promise<void>((resolve) => {
          releaseImport = resolve;
        });
        let reportImportLock!: (pid: number) => void;
        const importLockedUser = new Promise<number>((resolve) => {
          reportImportLock = resolve;
        });

        // Mirrors listing-import's established global order: lock the actor's
        // user row first, then revalidate/lock their membership row.
        const importAuthorization = db.transaction(async (tx) => {
          const rows = await tx.execute<{ pid: number }>(
            sql`SELECT pg_backend_pid() AS pid`,
          );
          const pid = rows[0]?.pid;
          if (!pid) throw new Error('failed to resolve import transaction pid');
          await tx.execute(
            sql`SELECT id FROM users WHERE id = ${memberId}::uuid FOR UPDATE`,
          );
          reportImportLock(pid);
          await importMayContinue;
          await tx
            .select({ id: orgMembers.id })
            .from(orgMembers)
            .where(eq(orgMembers.userId, memberId))
            .for('update');
        });

        const importPid = await importLockedUser;
        const membershipMutation = mutateMembership({
          orgId: org.id,
          userId: memberId,
        });

        // Ensure the lifecycle mutation has reached its conflicting lock before
        // the import proceeds. Membership -> user closes a real cycle; with
        // user -> membership ordering only the lifecycle mutation waits.
        await waitUntilBlockedBy(importPid);
        releaseImport();

        const results = await Promise.allSettled([
          importAuthorization,
          membershipMutation,
        ]);
        expect(results.map((result) => result.status)).toEqual([
          'fulfilled',
          'fulfilled',
        ]);
      },
    );
  });

  describe('atomic seat gate (acceptInvitation opts.seatLimit)', () => {
    it('rejects the accept when the team is at the limit (invite stays pending)', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const email = 'late@test.local';
      const userId = await seedUser(email);
      const invite = await inviteToOrganization({
        orgId: org.id,
        email,
        invitedByUserId: ownerId,
      });

      // seatLimit 1 = the owner already fills the only seat.
      await expect(
        acceptInvitation({ token: invite.token, userId }, { seatLimit: 1 }),
      ).rejects.toMatchObject({ code: 'seat_limit_reached' });
      expect(await countActiveMembers(org.id)).toBe(1);
      const [inv] = await db
        .select({ status: orgInvitations.status })
        .from(orgInvitations)
        .where(eq(orgInvitations.id, invite.id));
      expect(inv?.status).toBe('pending'); // accept-able later
    });

    it('two simultaneous accepts of the LAST seat: exactly one wins', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      // seatLimit 2, owner occupies 1 → exactly one seat left for two racers.
      const emailA = 'racer.a@test.local';
      const emailB = 'racer.b@test.local';
      const userA = await seedUser(emailA);
      const userB = await seedUser(emailB);
      const invA = await inviteToOrganization({
        orgId: org.id,
        email: emailA,
        invitedByUserId: ownerId,
      });
      const invB = await inviteToOrganization({
        orgId: org.id,
        email: emailB,
        invitedByUserId: ownerId,
      });

      const results = await Promise.allSettled([
        acceptInvitation(
          { token: invA.token, userId: userA },
          { seatLimit: 2 },
        ),
        acceptInvitation(
          { token: invB.token, userId: userB },
          { seatLimit: 2 },
        ),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter(
        (r): r is PromiseRejectedResult => r.status === 'rejected',
      );
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0]?.reason).toMatchObject({ code: 'seat_limit_reached' });
      expect(await countActiveMembers(org.id)).toBe(2); // never 3
    });

    it('targets the exact invitation when invitationId is provided', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const email = 'exact@test.local';
      const userId = await seedUser(email);
      const invite = await inviteToOrganization({
        orgId: org.id,
        email,
        invitedByUserId: ownerId,
      });

      // A mismatched id + token pair must not accept anything.
      await expect(
        acceptInvitation(
          { token: invite.token, userId },
          { invitationId: randomUUID() },
        ),
      ).rejects.toMatchObject({ code: 'invitation_not_found' });

      const membership = await acceptInvitation(
        { token: invite.token, userId },
        { seatLimit: 10, invitationId: invite.id },
      );
      expect(membership.orgId).toBe(org.id);
    });
  });

  describe('honest mutations (no silent no-ops)', () => {
    it('changeMemberRole / setMemberCaps / removeMember error on a foreign user id', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      // Real user row (workspace fence FKs require it) who is not a member.
      const foreign = await seedUser();

      await expect(
        changeMemberRole({ orgId: org.id, userId: foreign, role: 'viewer', actorUserId: ownerId }),
      ).rejects.toMatchObject({ code: 'not_a_member' });
      await expect(
        setMemberCaps({ orgId: org.id, userId: foreign, caps: { video: 3 }, actorUserId: ownerId }),
      ).rejects.toMatchObject({ code: 'not_a_member' });
      await expect(
        removeMember({ orgId: org.id, userId: foreign }),
      ).rejects.toMatchObject({ code: 'not_a_member' });
    });

    it('changeMemberRole / setMemberCaps error on a REMOVED member (active-only)', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      const agentId = await seedUser();
      await db.insert(orgMembers).values({
        orgId: org.id,
        userId: agentId,
        role: 'agent',
        status: 'removed',
      });

      await expect(
        changeMemberRole({ orgId: org.id, userId: agentId, role: 'viewer', actorUserId: ownerId }),
      ).rejects.toMatchObject({ code: 'not_a_member' });
      await expect(
        setMemberCaps({ orgId: org.id, userId: agentId, caps: { video: 3 }, actorUserId: ownerId }),
      ).rejects.toMatchObject({ code: 'not_a_member' });
    });

    it('setMemberCaps refuses to cap the owner (owner_cap_forbidden)', async () => {
      const ownerId = await seedUser();
      const { org } = await createOrganization({
        ownerUserId: ownerId,
        name: 'Team',
      });
      await expect(
        setMemberCaps({ orgId: org.id, userId: ownerId, caps: { video: 3 }, actorUserId: ownerId }),
      ).rejects.toMatchObject({ code: 'owner_cap_forbidden' });
    });
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  createOrganization,
  db,
  inviteToOrganization,
  listings,
  organizations,
  orgInvitations,
  orgMembers,
  users,
  type User,
} from '@reeltor/db';

let currentUser: User | null = null;
vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => {
    if (!currentUser) throw new Error('test: no current user');
    return currentUser;
  },
  ensureUserCached: async () => {
    if (!currentUser) throw new Error('test: no current user');
    return currentUser;
  },
  UnauthenticatedError: class UnauthenticatedError extends Error {},
}));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
// BILL-01: seat caps come from the REAL TeamPolicy path (getSubscriptionAccess
// → resolveTeamPolicyFromAccess). Do NOT mock seatCapForOwner. Seat Stripe sync
// is pinned OFF so invite/remove/accept paths stay pure DB tests.
// Interval completeness is toggled via a Proxy over the real env so incomplete
// annual / mismatched monthly fixtures exercise live matrix outcomes.
const seatEnvFlags = vi.hoisted(() => ({
  dropMonthly: false,
  dropAnnual: false,
}));
vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  return {
    ...actual,
    env: new Proxy(actual.env, {
      get(target, prop, receiver) {
        if (
          seatEnvFlags.dropAnnual &&
          (prop === 'STRIPE_SEAT_PRICE_ID_ANNUAL' ||
            prop === 'NEXT_PUBLIC_SEAT_PRICE_USD_ANNUAL')
        ) {
          return undefined;
        }
        if (
          seatEnvFlags.dropMonthly &&
          (prop === 'STRIPE_SEAT_PRICE_ID' ||
            prop === 'STRIPE_SEAT_PRICE_ID_MONTHLY' ||
            prop === 'NEXT_PUBLIC_SEAT_PRICE_USD' ||
            prop === 'NEXT_PUBLIC_SEAT_PRICE_USD_MONTHLY')
        ) {
          return undefined;
        }
        return Reflect.get(target, prop, receiver);
      },
    }),
  };
});
const syncSeatSpy = vi.hoisted(() =>
  vi.fn(async (_orgId?: string) => null as number | null),
);

const {
  createTeamAction,
  updateOrgProfileAction,
  inviteMemberAction,
  changeRoleAction,
  setCapsAction,
  removeMemberAction,
  revokeInviteAction,
  switchActiveOrgAction,
  acceptInviteAction,
  leaveTeamAction,
} = await import('@/app/[locale]/app/team/_actions');

async function seedUser(): Promise<User> {
  const [u] = await db
    .insert(users)
    .values({ email: `${Math.random().toString(36).slice(2)}@test.local` })
    .returning();
  return u!;
}

type SubSeed = {
  plan: 'solo' | 'pro' | 'custom';
  status?: string;
  billingInterval?: 'month' | 'year';
  compedUntil?: Date | null;
  /** null/blank exercises deny; default sub_live for happy-path Team tests. */
  stripeSubscriptionId?: string | null;
  /** When true, sets compReason=externally_billed for authorized external contracts. */
  authorizedExternallyBilled?: boolean;
};

/** Seed a subscription so TeamPolicy resolves from real plan/status/interval. */
async function giveSub(_userId: string, _seed?: SubSeed) {
  // No-op in OSS mode (no subscriptions table)
}

type SeededOrg = Awaited<ReturnType<typeof createOrganization>>['org'];

async function seedTeam(
  plan?: 'pro' | 'custom' | 'solo',
  opts?: { billingInterval?: 'month' | 'year'; withAgent?: true },
): Promise<{ owner: User; org: SeededOrg; agent: User }>;
async function seedTeam(
  plan: 'pro' | 'custom' | 'solo',
  opts: { billingInterval?: 'month' | 'year'; withAgent: false },
): Promise<{ owner: User; org: SeededOrg; agent: null }>;
async function seedTeam(
  plan: 'pro' | 'custom' | 'solo' = 'pro',
  opts: { billingInterval?: 'month' | 'year'; withAgent?: boolean } = {},
) {
  const owner = await seedUser();
  await giveSub(owner.id, {
    plan,
    billingInterval: opts.billingInterval ?? 'month',
  });
  const { org } = await createOrganization({
    ownerUserId: owner.id,
    name: 'Actions Team',
  });
  let agent: User | null = null;
  if (opts.withAgent !== false) {
    agent = await seedUser();
    await db
      .insert(orgMembers)
      .values({ orgId: org.id, userId: agent.id, role: 'agent' });
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(eq(users.id, agent.id));
  }
  return { owner, org, agent };
}

describe('team server actions', () => {
  beforeEach(async () => {
    currentUser = null;
    seatEnvFlags.dropMonthly = false;
    seatEnvFlags.dropAnnual = false;
    // Fail-closed provider readiness: seed from the (possibly proxied) env.
    await db.delete(listings);
    await db.delete(orgInvitations);
    await db.update(users).set({ activeOrgId: null });
    await db.delete(orgMembers);
    // credit_ledger.org_id RESTRICTs the org delete — clear it first.
    await db.delete(organizations);
    await db.delete(users);
  });

  it('createTeam rejects company names outside the 2–80 code-point bound', async () => {
    const owner = await seedUser();
    await giveSub(owner.id, { plan: 'pro' });
    currentUser = owner;
    await expect(createTeamAction({ name: 'A' })).resolves.toEqual({
      ok: false,
      error: 'name_too_short',
    });
    await expect(createTeamAction({ name: 'A'.repeat(81) })).resolves.toEqual({
      ok: false,
      error: 'name_too_long',
    });
    const ok = await createTeamAction({ name: 'A'.repeat(80) });
    expect(ok.ok).toBe(true);

    // 79 ASCII + emoji = 80 code points but 81 UTF-16 units — server must accept.
    const emoji = '🎯';
    const at80 = 'A'.repeat(79) + emoji;
    expect(at80.length).toBeGreaterThan(80);
    const owner2 = await seedUser();
    await giveSub(owner2.id, { plan: 'pro' });
    currentUser = owner2;
    const emojiOk = await createTeamAction({ name: at80 });
    expect(emojiOk.ok).toBe(true);

    // 81 code points with astral emoji must reject as too long.
    const at81 = 'A'.repeat(79) + emoji + 'B';
    expect([...at81].length).toBe(81);
    const owner3 = await seedUser();
    await giveSub(owner3.id, { plan: 'pro' });
    currentUser = owner3;
    await expect(createTeamAction({ name: at81 })).resolves.toEqual({
      ok: false,
      error: 'name_too_long',
    });
  });

  it('createTeam rejects NUL / Cc / newline / lone surrogate / format controls', async () => {
    const owner = await seedUser();
    await giveSub(owner.id, { plan: 'pro' });
    currentUser = owner;

    const invalid = [
      'A\u0000B', // NUL
      'AB\u0007', // bell (Cc)
      'Hi\nThere', // newline
      'A\tB', // tab
      'A\uD800B', // lone high surrogate
      'A\u200BB', // ZWSP
      'A\u202EB', // RLO bidi override
      'A\u00ADB', // soft hyphen
    ];
    for (const name of invalid) {
      await expect(createTeamAction({ name })).resolves.toEqual({
        ok: false,
        error: 'name_invalid',
      });
    }

    // Family ZWJ sequence still accepted.
    const family = '👨‍👩‍👧';
    const ok = await createTeamAction({ name: family });
    expect(ok.ok).toBe(true);
  });

  it('updateOrgProfile bounds name/brand and clears empty brand', async () => {
    const { owner, org } = await seedTeam();
    currentUser = owner;

    await expect(
      updateOrgProfileAction({ name: 'A', brandName: 'Ok' }),
    ).resolves.toEqual({ ok: false, error: 'name_too_short' });
    await expect(
      updateOrgProfileAction({ name: 'A'.repeat(81), brandName: 'Ok' }),
    ).resolves.toEqual({ ok: false, error: 'name_too_long' });
    await expect(
      updateOrgProfileAction({ name: 'Valid Co', brandName: 'X' }),
    ).resolves.toEqual({ ok: false, error: 'name_too_short' });
    await expect(
      updateOrgProfileAction({ name: 'Valid Co', brandName: 'B'.repeat(81) }),
    ).resolves.toEqual({ ok: false, error: 'name_too_long' });

    // Set a brand, then clear it with empty string.
    const setBrand = await updateOrgProfileAction({
      name: 'Valid Co',
      brandName: 'Palermo Realty',
    });
    expect(setBrand.ok).toBe(true);
    const [withBrand] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, org.id));
    expect(withBrand?.brandName).toBe('Palermo Realty');

    const clearBrand = await updateOrgProfileAction({
      name: 'Valid Co',
      brandName: '   ',
    });
    expect(clearBrand.ok).toBe(true);
    const [cleared] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, org.id));
    expect(cleared?.name).toBe('Valid Co');
    expect(cleared?.brandName).toBeNull();
  });

  it('updateOrgProfile rejects NUL / Cc / newline / surrogate / format and 80/81 astral', async () => {
    const { owner } = await seedTeam();
    currentUser = owner;
    const emoji = '🎯';

    for (const brandName of [
      'A\u0000B',
      'Hi\nThere',
      'A\uD800B',
      'A\u200BB',
      'A\u2066B',
    ]) {
      await expect(
        updateOrgProfileAction({ name: 'Valid Co', brandName }),
      ).resolves.toEqual({ ok: false, error: 'name_invalid' });
    }

    const at80 = 'A'.repeat(79) + emoji;
    await expect(
      updateOrgProfileAction({ name: at80, brandName: at80 }),
    ).resolves.toEqual({ ok: true });

    const at81 = 'A'.repeat(79) + emoji + 'B';
    await expect(
      updateOrgProfileAction({ name: at81, brandName: 'Ok' }),
    ).resolves.toEqual({ ok: false, error: 'name_too_long' });
    await expect(
      updateOrgProfileAction({ name: 'Valid Co', brandName: at81 }),
    ).resolves.toEqual({ ok: false, error: 'name_too_long' });
  });

  it('manager can invite an agent (creates a pending invite + token)', async () => {
    const { owner, org } = await seedTeam();
    currentUser = owner;
    const res = await inviteMemberAction({
      email: 'new@test.local',
      role: 'agent',
    });
    expect(res.ok).toBe(true);
    expect(res.inviteToken).toBeTruthy();
    const [inv] = await db.select().from(orgInvitations).where(eq(orgInvitations.orgId, org.id));
    expect(inv?.email).toBe('new@test.local');
    expect(inv?.status).toBe('pending');
  });

  it('re-inviting the same email refreshes the pending row (dedupe upsert)', async () => {
    const { owner, org } = await seedTeam();
    currentUser = owner;
    const first = await inviteMemberAction({
      email: 'dupe@test.local',
      role: 'agent',
    });
    const second = await inviteMemberAction({
      email: 'dupe@test.local',
      role: 'viewer',
    });
    expect(first.ok && second.ok).toBe(true);
    const rows = await db.select().from(orgInvitations).where(eq(orgInvitations.orgId, org.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.role).toBe('viewer'); // role refreshed
    expect(second.inviteToken).not.toBe(first.inviteToken); // token rotated
  });

  it('an agent cannot invite (manager-only)', async () => {
    const { agent } = await seedTeam();
    currentUser = agent;
    // requireManager()'s ForbiddenError comes back as the typed `forbidden`
    // code the Team page localizes. It must never escape as a raw throw: the
    // reachable case is a manager demoted while their Team page is still open,
    // who would otherwise see an error digest instead of a permission message.
    await expect(
      inviteMemberAction({ email: 'x@test.local', role: 'agent' }),
    ).resolves.toEqual({ ok: false, error: 'forbidden' });
  });

  it('invite is blocked once the seat cap is reached (MAX_TEAM_MEMBERS=1)', async () => {
    const prev = process.env.MAX_TEAM_MEMBERS;
    process.env.MAX_TEAM_MEMBERS = '1';
    try {
      const { owner, org } = await seedTeam('solo', { withAgent: false });
      currentUser = owner;
      const res = await inviteMemberAction({
        email: 'overflow@test.local',
        role: 'agent',
      });
      expect(res.ok).toBe(false);
      expect(res.error).toBe('seat_limit_reached');
      expect(org.id).toBeTruthy();
    } finally {
      if (prev === undefined) delete process.env.MAX_TEAM_MEMBERS;
      else process.env.MAX_TEAM_MEMBERS = prev;
    }
  });

  it('invite succeeds for Pro monthly self-serve TeamPolicy', async () => {
    const { owner } = await seedTeam('pro', {
      billingInterval: 'month',
      withAgent: false,
    });
    currentUser = owner;
    const res = await inviteMemberAction({
      email: 'new-pro@test.local',
      role: 'agent',
    });
    expect(res.ok).toBe(true);
    expect(res.inviteToken).toBeTruthy();
  });

  it('owner can invite a manager; a non-owner manager cannot (owner_only)', async () => {
    const { owner, org } = await seedTeam();
    // Promote a second, non-owner member to manager.
    const mgr = await seedUser();
    await db.insert(orgMembers).values({ orgId: org.id, userId: mgr.id, role: 'manager' });
    await db.update(users).set({ activeOrgId: org.id }).where(eq(users.id, mgr.id));

    // Owner CAN invite a manager.
    currentUser = owner;
    const ownerInvite = await inviteMemberAction({
      email: 'boss@test.local',
      role: 'manager',
    });
    expect(ownerInvite.ok).toBe(true);

    // Non-owner manager CANNOT invite a manager.
    currentUser = mgr;
    const blocked = await inviteMemberAction({
      email: 'peer@test.local',
      role: 'manager',
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toBe('owner_only');

    // But the non-owner manager CAN still invite an agent.
    const agentInvite = await inviteMemberAction({
      email: 'worker@test.local',
      role: 'agent',
    });
    expect(agentInvite.ok).toBe(true);
  });

  it('only the owner can promote a member to manager (owner_only)', async () => {
    const { owner, agent, org } = await seedTeam();
    // A second, non-owner manager who will attempt the promotion.
    const mgr = await seedUser();
    await db.insert(orgMembers).values({ orgId: org.id, userId: mgr.id, role: 'manager' });
    await db.update(users).set({ activeOrgId: org.id }).where(eq(users.id, mgr.id));

    // Non-owner manager cannot promote the agent to manager.
    currentUser = mgr;
    const blocked = await changeRoleAction({
      userId: agent.id,
      role: 'manager',
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toBe('owner_only');
    // ...but can still flip agent <-> viewer.
    const flip = await changeRoleAction({ userId: agent.id, role: 'viewer' });
    expect(flip.ok).toBe(true);

    // The owner CAN promote to manager.
    currentUser = owner;
    const promote = await changeRoleAction({
      userId: agent.id,
      role: 'manager',
    });
    expect(promote.ok).toBe(true);
    const [m] = await db
      .select()
      .from(orgMembers)
      .where(and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agent.id)));
    expect(m?.role).toBe('manager');
  });

  it('setCaps refuses to cap the owner (owner_cap_forbidden)', async () => {
    const { owner } = await seedTeam();
    currentUser = owner;
    const res = await setCapsAction({ userId: owner.id, video: 3 });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('owner_cap_forbidden');
  });

  it('setCaps on a removed member returns typed not_a_member (no digest 500)', async () => {
    const { owner, agent, org } = await seedTeam();
    // Remove the agent, then attempt to cap them.
    await db
      .update(orgMembers)
      .set({ status: 'removed' })
      .where(and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agent.id)));
    currentUser = owner;
    const res = await setCapsAction({ userId: agent.id, video: 3 });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('not_a_member');
  });

  it('manager can change an agent role but not the owner role', async () => {
    const { owner, agent, org } = await seedTeam();
    currentUser = owner;

    const ok = await changeRoleAction({ userId: agent.id, role: 'viewer' });
    expect(ok.ok).toBe(true);
    const [m] = await db
      .select()
      .from(orgMembers)
      .where(and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agent.id)));
    expect(m?.role).toBe('viewer');

    const guard = await changeRoleAction({ userId: owner.id, role: 'agent' });
    expect(guard.ok).toBe(false);
    expect(guard.error).toBe('cannot_change_owner');
  });

  it('manager can set per-agent caps', async () => {
    const { owner, agent, org } = await seedTeam();
    currentUser = owner;
    const res = await setCapsAction({
      userId: agent.id,
      video: 5,
      message: null,
    });
    expect(res.ok).toBe(true);
    const [m] = await db
      .select()
      .from(orgMembers)
      .where(and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agent.id)));
    expect(m?.monthlyVideoCap).toBe(5);
    expect(m?.monthlyMessageCap).toBeNull();
  });

  it('manager removes an agent and reassigns their listings', async () => {
    const { owner, agent, org } = await seedTeam();
    const [listing] = await db
      .insert(listings)
      .values({
        userId: agent.id,
        orgId: org.id,
        slug: `s-${Math.random().toString(36).slice(2)}`,
        addressFull: 'x',
        status: 'active',
      })
      .returning();
    const [personalListing] = await db
      .insert(listings)
      .values({
        userId: agent.id,
        orgId: null,
        slug: `personal-${Math.random().toString(36).slice(2)}`,
        addressFull: 'Personal listing',
        status: 'active',
      })
      .returning();
    currentUser = owner;

    const res = await removeMemberAction({
      userId: agent.id,
      reassignToUserId: owner.id,
    });
    expect(res.ok).toBe(true);

    const [l] = await db.select().from(listings).where(eq(listings.id, listing!.id));
    expect(l?.userId).toBe(owner.id); // reassigned to the manager
    const [personal] = await db.select().from(listings).where(eq(listings.id, personalListing!.id));
    expect(personal).toMatchObject({ userId: agent.id, orgId: null });

    const [m] = await db
      .select()
      .from(orgMembers)
      .where(and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agent.id)));
    expect(m?.status).toBe('removed');
  });

  it('manager cannot remove a member with assigned Team work without a target', async () => {
    const { owner, agent, org } = await seedTeam();
    const [listing] = await db
      .insert(listings)
      .values({
        userId: agent.id,
        orgId: org.id,
        slug: `assigned-${Math.random().toString(36).slice(2)}`,
        addressFull: 'Assigned Team listing',
        status: 'active',
      })
      .returning();
    currentUser = owner;

    const res = await removeMemberAction({ userId: agent.id });

    expect(res).toEqual({ ok: false, error: 'reassignment_required' });
    const [member] = await db
      .select({ status: orgMembers.status })
      .from(orgMembers)
      .where(and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agent.id)));
    const [preserved] = await db
      .select({ userId: listings.userId })
      .from(listings)
      .where(eq(listings.id, listing!.id));
    expect(member?.status).toBe('active');
    expect(preserved?.userId).toBe(agent.id);
  });

  it('manager cannot remove the owner', async () => {
    const { owner } = await seedTeam();
    currentUser = owner;
    const res = await removeMemberAction({ userId: owner.id });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('cannot_remove_owner');
  });

  it('manager can revoke a pending invite', async () => {
    const { owner, org } = await seedTeam();
    currentUser = owner;
    const invited = await inviteMemberAction({
      email: 'revoke@test.local',
      role: 'agent',
    });
    expect(invited.ok).toBe(true);
    const [inv] = await db.select().from(orgInvitations).where(eq(orgInvitations.orgId, org.id));
    const res = await revokeInviteAction({ inviteId: inv!.id });
    expect(res.ok).toBe(true);
    const [after] = await db.select().from(orgInvitations).where(eq(orgInvitations.id, inv!.id));
    expect(after?.status).toBe('revoked');
  });

  it('owner cannot switch away from their own team (owner_cannot_switch)', async () => {
    const { owner } = await seedTeam();
    currentUser = owner;
    const res = await switchActiveOrgAction({ orgId: null });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('owner_cannot_switch');
  });

  it('acceptInvite is blocked at the seat cap (MAX_TEAM_MEMBERS=1, no membership)', async () => {
    const prev = process.env.MAX_TEAM_MEMBERS;
    process.env.MAX_TEAM_MEMBERS = '1';
    try {
      const { owner, org } = await seedTeam('solo', { withAgent: false });
      const invitee = await seedUser();
      await inviteToOrganization({
        orgId: org.id,
        email: invitee.email,
        role: 'agent',
        invitedByUserId: owner.id,
      });
      const [inv] = await db
        .select({ token: orgInvitations.token })
        .from(orgInvitations)
        .where(eq(orgInvitations.email, invitee.email));

      currentUser = invitee;
      const res = await acceptInviteAction({ token: inv!.token });
      expect(res.ok).toBe(false);
      expect(res.error).toBe('seat_limit_reached');
      const rows = await db
        .select()
        .from(orgMembers)
        .where(and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, invitee.id)));
      expect(rows).toHaveLength(0);
    } finally {
      if (prev === undefined) delete process.env.MAX_TEAM_MEMBERS;
      else process.env.MAX_TEAM_MEMBERS = prev;
    }
  });

  it('an existing active member re-accepts at full cap without consuming a seat', async () => {
    // Grandfathered Solo team with owner + agent (already over maxMembers 1).
    // Re-accept of an existing member must not be seat-blocked (idempotent).
    const { owner, org, agent } = await seedTeam('solo', { withAgent: true });
    await inviteToOrganization({
      orgId: org.id,
      email: agent!.email,
      role: 'agent',
      invitedByUserId: owner.id,
    });
    const [inv] = await db
      .select({ token: orgInvitations.token })
      .from(orgInvitations)
      .where(eq(orgInvitations.email, agent!.email));

    currentUser = agent!;
    const res = await acceptInviteAction({ token: inv!.token });
    expect(res.ok).toBe(true);
    const active = await db
      .select()
      .from(orgMembers)
      .where(and(eq(orgMembers.orgId, org.id), eq(orgMembers.status, 'active')));
    expect(active).toHaveLength(2); // unchanged: idempotent re-accept
  });

  it('acceptInvite succeeds for Pro annual self-serve TeamPolicy', async () => {
    const { owner, org } = await seedTeam('pro', {
      billingInterval: 'year',
      withAgent: false,
    });
    const invitee = await seedUser();
    await inviteToOrganization({
      orgId: org.id,
      email: invitee.email,
      role: 'agent',
      invitedByUserId: owner.id,
    });
    const [inv] = await db
      .select({ token: orgInvitations.token })
      .from(orgInvitations)
      .where(eq(orgInvitations.email, invitee.email));
    currentUser = invitee;
    const res = await acceptInviteAction({ token: inv!.token });
    expect(res.ok).toBe(true);
  });

  it('acceptInvite surfaces typed invitation codes', async () => {
    const { owner, org } = await seedTeam('pro');

    // Unknown token.
    const stranger = await seedUser();
    currentUser = stranger;
    const notFound = await acceptInviteAction({ token: 'no-such-token' });
    expect(notFound.ok).toBe(false);
    expect(notFound.error).toBe('invitation_not_found');

    // Email mismatch: invite one address, accept as another user.
    await inviteToOrganization({
      orgId: org.id,
      email: 'someone.else@test.local',
      role: 'agent',
      invitedByUserId: owner.id,
    });
    const [mismatchInv] = await db
      .select({ token: orgInvitations.token })
      .from(orgInvitations)
      .where(eq(orgInvitations.email, 'someone.else@test.local'));
    const mismatch = await acceptInviteAction({ token: mismatchInv!.token });
    expect(mismatch.ok).toBe(false);
    expect(mismatch.error).toBe('invitation_email_mismatch');

    // Expired: age the invite past its TTL, then accept as the invitee.
    const invitee = await seedUser();
    await inviteToOrganization({
      orgId: org.id,
      email: invitee.email,
      role: 'agent',
      invitedByUserId: owner.id,
    });
    await db
      .update(orgInvitations)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(orgInvitations.email, invitee.email));
    const [expiredInv] = await db
      .select({ token: orgInvitations.token })
      .from(orgInvitations)
      .where(eq(orgInvitations.email, invitee.email));
    currentUser = invitee;
    const expired = await acceptInviteAction({ token: expiredInv!.token });
    expect(expired.ok).toBe(false);
    expect(expired.error).toBe('invitation_expired');
  });

  it('leaveTeam: a member self-leaves, active org cleared, roster shrinks', async () => {
    const { org, agent } = await seedTeam('pro');
    currentUser = agent;
    const res = await leaveTeamAction();
    expect(res.ok).toBe(true);

    const [m] = await db
      .select()
      .from(orgMembers)
      .where(and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agent.id)));
    expect(m?.status).toBe('removed');
    const [u] = await db.select().from(users).where(eq(users.id, agent.id));
    expect(u?.activeOrgId).toBeNull();
    const active = await db
      .select()
      .from(orgMembers)
      .where(and(eq(orgMembers.orgId, org.id), eq(orgMembers.status, 'active')));
    expect(active).toHaveLength(1); // owner only
  });

  it('leaveTeam: assigned Team work follows the member to the owner atomically', async () => {
    const { owner, org, agent } = await seedTeam('pro');
    const [listing] = await db
      .insert(listings)
      .values({
        userId: agent.id,
        orgId: org.id,
        slug: `leave-${Math.random().toString(36).slice(2)}`,
        addressFull: 'Leaving agent listing',
        status: 'active',
      })
      .returning();
    currentUser = agent;

    expect(await leaveTeamAction()).toEqual({ ok: true });

    const [moved] = await db.select().from(listings).where(eq(listings.id, listing!.id));
    const [membership] = await db
      .select()
      .from(orgMembers)
      .where(and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, agent.id)));
    expect(moved?.userId).toBe(owner.id);
    expect(membership?.status).toBe('removed');
  });

  it('leaveTeam: the owner is blocked (owner_cannot_leave)', async () => {
    const { owner } = await seedTeam('pro');
    currentUser = owner;
    const res = await leaveTeamAction();
    expect(res.ok).toBe(false);
    expect(res.error).toBe('owner_cannot_leave');
  });

  it('leaveTeam: a solo user with no team fails with not_a_member', async () => {
    currentUser = await seedUser();
    const res = await leaveTeamAction();
    expect(res.ok).toBe(false);
    expect(res.error).toBe('not_a_member');
  });
});

import { randomBytes, randomUUID } from 'node:crypto';
import { and, desc, eq, gt, isNull, ne, or, sql } from 'drizzle-orm';
import { db } from './client';
import { notifyOrgOwner } from './notifications';
import {
  agentProfile,
  conversations,
  jobOutbox,
  leads,
  listingImports,
  listings,
  marketingBrandMemory,
  marketingEvents,
  marketingGenerationLocks,
  marketingPosts,
  organizations,
  orgInvitations,
  orgMembers,
  users,
  videos,
  viewings,
  type OrgInvitation,
  type OrgMember,
  type OrgRole,
  type Organization,
} from './schema';
import { lockWorkspaceTransition } from './workspace-scope';
import {
  assertNoOpenWorkspaceMutation,
  bumpWorkspaceAuthorityEpoch,
  reapWorkspaceMutationFence,
} from './workspace-mutation-fence';
import {
  OrgNameValidationError,
  parseBrandName,
  parseCompanyName,
  safeBrandName,
} from './org-name';

export {
  ORG_NAME_MAX,
  ORG_NAME_MIN,
  ORG_NAME_UTF16_CEILING,
  ORG_NAME_ZWJ,
  OrgNameValidationError,
  hasDisallowedOrgNameChars,
  isOrgNameErrorCode,
  normalizeOrgDisplayName,
  parseBrandName,
  parseCompanyName,
  safeBrandName,
  stripDisallowedOrgNameChars,
  unicodeCodePointLength,
  unicodeCodePointSlice,
  type OrgNameErrorCode,
} from './org-name';

/**
 * Resolve a user's display name for a team-event notification, reusing the
 * team-page precedence: agentProfile.displayName -> users.name -> users.email.
 * Returns null only if the user row is missing (caller then skips the emit).
 * Best-effort: any read failure resolves to null so a notification path can
 * never break the mutation it decorates.
 */
async function resolveMemberDisplayName(
  userId: string,
): Promise<string | null> {
  try {
    const [row] = await db
      .select({
        email: users.email,
        userName: users.name,
        displayName: agentProfile.displayName,
      })
      .from(users)
      .leftJoin(agentProfile, eq(agentProfile.userId, users.id))
      .where(eq(users.id, userId));
    if (!row) return null;
    return row.displayName?.trim() || row.userName?.trim() || row.email;
  } catch {
    return null;
  }
}

// A Drizzle transaction handle (or the base db) — lets callers compose.
type Executor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Global membership-lifecycle lock order: users -> org_members.
 *
 * Import authorization and account deletion already lock the actor's user row
 * before inspecting or mutating membership. Every lifecycle path that will
 * subsequently write org_members must do the same, otherwise concurrent
 * offboarding can form a users <-> org_members deadlock cycle.
 */
async function lockMembershipUser(
  tx: Transaction,
  userId: string,
): Promise<boolean> {
  const [user] = await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, userId))
    .for('update');
  return !!user;
}

export interface OrgContext {
  org: Organization;
  membership: OrgMember;
  role: OrgRole;
  /** Active member user ids of the active org. */
  memberUserIds: string[];
  memberCount: number;
  /** True when the org has exactly one active member (behaves like solo). */
  isSolo: boolean;
}

export interface MemberCaps {
  video?: number | null;
  message?: number | null;
  touchup?: number | null;
}

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Typed errors so the web layer maps them to 402/403 responses + i18n copy. */
export class OrgError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
    this.name = 'OrgError';
  }
}

/**
 * Shared company-name validation used by create/update org boundaries.
 * Delegates to the pure `@reeltor/db/org-name` contract (NFC, controls,
 * unpaired surrogates, code-point bounds). Throws OrgError with stable codes
 * `name_too_short` | `name_too_long` | `name_invalid` (message === code).
 */
export function validateCompanyName(raw: string): string {
  try {
    return parseCompanyName(raw);
  } catch (err) {
    if (err instanceof OrgNameValidationError) {
      throw new OrgError(err.code, err.code);
    }
    throw err;
  }
}

/**
 * Brand validation: empty/whitespace/null clears to null; non-empty brands use
 * the same pure contract as company names.
 */
export function validateBrandName(
  raw: string | null | undefined,
): string | null {
  try {
    return parseBrandName(raw);
  } catch (err) {
    if (err instanceof OrgNameValidationError) {
      throw new OrgError(err.code, err.code);
    }
    throw err;
  }
}

/** Typed invitation failure. `code` is one of: invitation_not_found,
 *  invitation_not_pending, invitation_expired, invitation_email_mismatch,
 *  owner_cannot_join, already_in_team, seat_limit_reached. The web layer
 *  surfaces the code (i18n'd by the UI) and keeps `message` for logs. */
export class InvitationError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
    this.name = 'InvitationError';
  }
}

/**
 * Terminal invitation-state outcomes from the shared claim/transition primitive.
 * Callers that must persist expiry commit the transaction, then map these to
 * InvitationError — never throw InvitationError inside the tx for these states.
 */
export type InvitationTransitionReason =
  | 'expired'
  | 'revoked'
  | 'accepted'
  | 'stale_token'
  | 'not_found';

export type InvitationTransitionResult =
  | { ok: true; invitation: OrgInvitation }
  | {
      ok: false;
      reason: InvitationTransitionReason;
      invitation?: OrgInvitation;
    };

function invitationTransitionError(
  reason: InvitationTransitionReason,
): InvitationError {
  switch (reason) {
    case 'expired':
      return new InvitationError('invitation expired', 'invitation_expired');
    case 'revoked':
      return new InvitationError(
        'invitation is revoked',
        'invitation_not_pending',
      );
    case 'accepted':
      return new InvitationError(
        'invitation is accepted',
        'invitation_not_pending',
      );
    case 'stale_token':
      return new InvitationError(
        'invitation token is stale',
        'invitation_not_found',
      );
    case 'not_found':
    default:
      return new InvitationError('invitation not found', 'invitation_not_found');
  }
}

/**
 * Conditionally claim a pending invitation under a row lock (FOR UPDATE).
 *
 * Exact identity is token and/or invitationId (+ optional orgId). When both id
 * and token are provided, both must match the locked row (token rotation /
 * resend invalidates the old token as `stale_token`).
 *
 * Expiry is persisted inside the caller's transaction and returned as a typed
 * failure — the caller must commit, then throw/map. Never throws for terminal
 * invitation states.
 */
async function claimPendingInvitation(
  tx: Transaction,
  identity: {
    token?: string;
    invitationId?: string;
    orgId?: string;
  },
): Promise<InvitationTransitionResult> {
  let invite: OrgInvitation | undefined;

  if (identity.invitationId) {
    const where = identity.orgId
      ? and(
          eq(orgInvitations.id, identity.invitationId),
          eq(orgInvitations.orgId, identity.orgId),
        )
      : eq(orgInvitations.id, identity.invitationId);
    const [row] = await tx
      .select()
      .from(orgInvitations)
      .where(where)
      .for('update')
      .limit(1);
    if (!row) return { ok: false, reason: 'not_found' };
    if (identity.token && row.token !== identity.token) {
      return { ok: false, reason: 'stale_token', invitation: row };
    }
    invite = row;
  } else if (identity.token) {
    const where = identity.orgId
      ? and(
          eq(orgInvitations.token, identity.token),
          eq(orgInvitations.orgId, identity.orgId),
        )
      : eq(orgInvitations.token, identity.token);
    const [row] = await tx
      .select()
      .from(orgInvitations)
      .where(where)
      .for('update')
      .limit(1);
    if (!row) return { ok: false, reason: 'not_found' };
    invite = row;
  } else {
    return { ok: false, reason: 'not_found' };
  }

  if (invite.status === 'revoked') {
    return { ok: false, reason: 'revoked', invitation: invite };
  }
  if (invite.status === 'accepted') {
    return { ok: false, reason: 'accepted', invitation: invite };
  }
  if (invite.status === 'expired') {
    return { ok: false, reason: 'expired', invitation: invite };
  }
  if (invite.status !== 'pending') {
    return { ok: false, reason: 'stale_token', invitation: invite };
  }

  if (invite.expiresAt && invite.expiresAt.getTime() < Date.now()) {
    const [expired] = await tx
      .update(orgInvitations)
      .set({ status: 'expired' })
      .where(
        and(
          eq(orgInvitations.id, invite.id),
          eq(orgInvitations.token, invite.token),
          eq(orgInvitations.status, 'pending'),
        ),
      )
      .returning();
    return {
      ok: false,
      reason: 'expired',
      invitation: expired ?? { ...invite, status: 'expired' },
    };
  }

  return { ok: true, invitation: invite };
}

function baseSlugify(name: string): string {
  const s = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s.length > 0 ? s.slice(0, 48) : 'team';
}

async function uniqueOrgSlug(
  executor: Executor,
  name: string,
): Promise<string> {
  const base = baseSlugify(name);
  for (let attempt = 0; attempt < 6; attempt++) {
    const candidate =
      attempt === 0 ? base : `${base}-${randomBytes(3).toString('hex')}`;
    const [existing] = await executor
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.slug, candidate))
      .limit(1);
    if (!existing) return candidate;
  }
  return `${base}-${randomUUID().slice(0, 8)}`;
}

/**
 * Create a brokerage owned by `ownerUserId`, add the owner as a manager, and
 * make it the owner's active org. Atomic. The slug check-then-insert can race a
 * concurrent create for the same base slug — that unique violation is retried
 * with a fresh random suffix a bounded number of times. A violation of the
 * one-owned-org unique index is NOT retriable and fails fast as
 * OrgError('already_owns_org').
 *
 * Balance continuity: the owner's pre-existing PERSONAL ledger rows (org_id
 * NULL) are re-stamped with the new org's id inside the same transaction, so
 * their balance carries into the team pool exactly. Without this the rows go
 * dark forever — owners are pinned to their org (setActiveOrg) and can never
 * read or spend the personal scope again. Clamp/expiry/clawback already
 * operate on the owned-org scope and refund scope resolution copies from the
 * spend row, so the re-stamp is consistent everywhere downstream.
 */
export async function createOrganization(input: {
  ownerUserId: string;
  name: string;
}): Promise<{ org: Organization; membership: OrgMember }> {
  const name = validateCompanyName(input.name);
  await reapWorkspaceMutationFence(input.ownerUserId);

  // v1 policy: ONE active team membership per user, total. Content tables have
  // no org stamps in v1, so a user in two teams would make bulk offboarding a
  // cross-tenant seizure. Owner check first so a double-create keeps its
  // established code; then reject creating while an active member elsewhere.
  const owned = await getOwnedOrganization(input.ownerUserId);
  if (owned) {
    throw new OrgError('user already owns an organization', 'already_owns_org');
  }
  const [activeMembership] = await db
    .select({ id: orgMembers.id })
    .from(orgMembers)
    .where(
      and(
        eq(orgMembers.userId, input.ownerUserId),
        eq(orgMembers.status, 'active'),
      ),
    )
    .limit(1);
  if (activeMembership) {
    throw new OrgError('user already belongs to a team', 'already_in_team');
  }

  let lastErr: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        // Global money-path order: transition -> membership/user rows ->
        // ledger migration. Credit mutations take this same stable user lock
        // before resolving Personal vs Team.
        await lockWorkspaceTransition(tx, input.ownerUserId);
        await assertNoOpenWorkspaceMutation(tx, input.ownerUserId);
        await lockMembershipUser(tx, input.ownerUserId);
        const slug =
          attempt === 0
            ? await uniqueOrgSlug(tx, name)
            : `${baseSlugify(name)}-${randomBytes(3).toString('hex')}`;
        const [org] = await tx
          .insert(organizations)
          .values({ name, slug, ownerUserId: input.ownerUserId })
          .returning();
        if (!org) throw new Error('failed to create organization');

        const [membership] = await tx
          .insert(orgMembers)
          .values({
            orgId: org.id,
            userId: input.ownerUserId,
            role: 'manager',
            status: 'active',
          })
          .returning();
        if (!membership) throw new Error('failed to create owner membership');

        await tx
          .update(users)
          .set({ activeOrgId: org.id })
          .where(eq(users.id, input.ownerUserId));
        await bumpWorkspaceAuthorityEpoch(tx, input.ownerUserId);

        // The owner's Personal workspace becomes the Team workspace as one
        // atomic transition. Deferred parent/child scope triggers validate the
        // linked graph at commit after every root has been re-stamped.
        await tx
          .update(listings)
          .set({ orgId: org.id })
          .where(
            and(eq(listings.userId, input.ownerUserId), isNull(listings.orgId)),
          );
        await tx
          .update(videos)
          .set({ orgId: org.id })
          .where(
            and(eq(videos.userId, input.ownerUserId), isNull(videos.orgId)),
          );
        await tx
          .update(conversations)
          .set({ orgId: org.id })
          .where(
            and(
              eq(conversations.userId, input.ownerUserId),
              isNull(conversations.orgId),
            ),
          );
        await tx
          .update(leads)
          .set({ orgId: org.id })
          .where(and(eq(leads.userId, input.ownerUserId), isNull(leads.orgId)));
        await tx
          .update(viewings)
          .set({ orgId: org.id })
          .where(
            and(eq(viewings.userId, input.ownerUserId), isNull(viewings.orgId)),
          );
        await tx
          .update(marketingPosts)
          .set({ orgId: org.id })
          .where(
            and(
              eq(marketingPosts.userId, input.ownerUserId),
              isNull(marketingPosts.orgId),
            ),
          );
        await tx
          .update(listingImports)
          .set({ orgId: org.id })
          .where(
            and(
              eq(listingImports.userId, input.ownerUserId),
              isNull(listingImports.orgId),
            ),
          );
        await tx
          .update(marketingEvents)
          .set({ orgId: org.id })
          .where(
            and(
              eq(marketingEvents.userId, input.ownerUserId),
              isNull(marketingEvents.orgId),
            ),
          );
        await tx
          .update(marketingBrandMemory)
          .set({ orgId: org.id })
          .where(
            and(
              eq(marketingBrandMemory.userId, input.ownerUserId),
              isNull(marketingBrandMemory.orgId),
            ),
          );
        await tx
          .update(marketingGenerationLocks)
          .set({ orgId: org.id })
          .where(
            and(
              eq(marketingGenerationLocks.userId, input.ownerUserId),
              isNull(marketingGenerationLocks.orgId),
            ),
          );

        // Import/classification outbox payloads carry a denormalized workspace
        // identity. Move any not-yet-published Personal payload with its root
        // row so a queued worker cannot reject the newly-Team-owned record as
        // cross-workspace. Rows without an explicit user/org pair (for example
        // video-id-only jobs) resolve ownership from their authoritative root.
        await tx.execute(sql`
          UPDATE ${jobOutbox}
          SET payload = jsonb_set(
            ${jobOutbox.payload},
            '{orgId}',
            to_jsonb(${org.id}::text),
            false
          )
          WHERE ${jobOutbox.status} IN ('pending', 'publishing')
            AND ${jobOutbox.payload}->>'userId' = ${input.ownerUserId}
            AND ${jobOutbox.payload} ? 'orgId'
            AND ${jobOutbox.payload}->'orgId' = 'null'::jsonb
        `);

        return { org, membership };
      });
    } catch (err) {
      const constraint = uniqueViolationConstraint(err);
      if (constraint !== null) {
        // The one-owned-org index can never be satisfied by retrying.
        if (constraint === 'organizations_owner_unique') {
          throw new OrgError(
            'user already owns an organization',
            'already_owns_org',
          );
        }
        // A concurrent invite-accept slipped the user into another team between
        // the pre-transaction `already_in_team` guard and this owner-membership
        // insert (create-vs-join TOCTOU). The partial unique index on
        // (user_id) WHERE status='active' rejects the second active membership;
        // surface it as the same typed error the pre-check throws. Not
        // retryable — retrying re-hits the constraint.
        if (constraint === 'org_members_one_active_per_user') {
          throw new OrgError(
            'user already belongs to a team',
            'already_in_team',
          );
        }
        // Slug collision (or a driver shape that hides the constraint name):
        // retry with a fresh random suffix.
        if (attempt < 3) {
          lastErr = err;
          continue;
        }
      }
      throw err;
    }
  }
  throw lastErr ?? new Error('failed to create organization');
}

/**
 * The violated constraint/index name when `err` is a Postgres 23505 unique
 * violation, '' when the driver didn't surface a name, null when it isn't a
 * unique violation at all. Handles both raw driver errors and drizzle's
 * wrapped errors (original driver error on `cause`); postgres-js names the
 * field `constraint_name`, node-postgres names it `constraint`.
 */
function uniqueViolationConstraint(err: unknown): string | null {
  const candidates = [err, (err as { cause?: unknown } | null)?.cause];
  for (const e of candidates) {
    if (typeof e !== 'object' || e === null) continue;
    const pg = e as {
      code?: string;
      constraint_name?: string;
      constraint?: string;
    };
    if (pg.code === '23505') {
      return pg.constraint_name ?? pg.constraint ?? '';
    }
  }
  return null;
}

/**
 * The set of ACTIVE member user ids of this user's active org. Solo (no active
 * org) → just the user. Used for cross-agent aggregate views (roster, pipeline).
 *
 * Fail closed on a dangling active_org_id: if the user has no ACTIVE
 * membership in the org their pointer names, return just [userId] (mirrors
 * getOrgContext returning null) — a stale pointer must never expose another
 * team's roster.
 */
export async function resolveMemberUserIds(userId: string): Promise<string[]> {
  const [u] = await db
    .select({ activeOrgId: users.activeOrgId })
    .from(users)
    .where(eq(users.id, userId));
  const activeOrgId = u?.activeOrgId ?? null;
  if (!activeOrgId) return [userId];

  const rows = await db
    .select({ userId: orgMembers.userId })
    .from(orgMembers)
    .where(
      and(eq(orgMembers.orgId, activeOrgId), eq(orgMembers.status, 'active')),
    );
  const ids = rows.map((r) => r.userId);
  // The caller must themselves be an active member (also covers the defensive
  // empty-set case) — otherwise their pointer is dangling; fall back to solo.
  return ids.includes(userId) ? ids : [userId];
}

export async function getOrgContext(
  userId: string,
): Promise<OrgContext | null> {
  const [u] = await db
    .select({ activeOrgId: users.activeOrgId })
    .from(users)
    .where(eq(users.id, userId));
  const activeOrgId = u?.activeOrgId ?? null;
  if (!activeOrgId) return null;

  const [org] = await db
    .select()
    .from(organizations)
    .where(eq(organizations.id, activeOrgId));
  if (!org) return null;

  const [membership] = await db
    .select()
    .from(orgMembers)
    .where(
      and(
        eq(orgMembers.orgId, activeOrgId),
        eq(orgMembers.userId, userId),
        eq(orgMembers.status, 'active'),
      ),
    );
  if (!membership) return null;

  const memberRows = await db
    .select({ userId: orgMembers.userId })
    .from(orgMembers)
    .where(
      and(eq(orgMembers.orgId, activeOrgId), eq(orgMembers.status, 'active')),
    );
  const memberUserIds = memberRows.map((r) => r.userId);

  return {
    org,
    membership,
    role: membership.role,
    memberUserIds,
    memberCount: memberUserIds.length,
    isSolo: memberUserIds.length === 1,
  };
}

/** The org this user OWNS, if any (one-owned-org invariant). Null otherwise. */
export async function getOwnedOrganization(
  userId: string,
  executor: Executor = db,
): Promise<Organization | null> {
  const [org] = await executor
    .select()
    .from(organizations)
    .where(eq(organizations.ownerUserId, userId))
    .limit(1);
  return org ?? null;
}

/** Count of ACTIVE members in an org — the web seat-gate reads this. */
export async function countActiveMembers(
  orgId: string,
  executor: Executor = db,
): Promise<number> {
  const [row] = await executor
    .select({ n: sql<number>`count(*)::int` })
    .from(orgMembers)
    .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.status, 'active')));
  return row?.n ?? 0;
}

/**
 * Create OR refresh the single live pending invite for (org, lowercased email).
 * Re-inviting an already-pending email conditionally updates role/token/expiry
 * on the pending row (old token invalid immediately). Concurrent accept serializes
 * on the same row lock; if accept wins first, a fresh pending row is inserted.
 * 7-day TTL. Email is case-normalized (trim + lower).
 */
export async function inviteToOrganization(input: {
  orgId: string;
  email: string;
  role?: OrgRole;
  invitedByUserId: string;
}): Promise<OrgInvitation> {
  const email = input.email.trim().toLowerCase();
  const role = input.role ?? 'agent';

  return db.transaction(async (tx) => {
    const token = randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS);

    // Conditional refresh of the single pending row — rotates token/role and
    // invalidates any in-flight accept holding the previous token.
    const [refreshed] = await tx
      .update(orgInvitations)
      .set({
        role,
        token,
        invitedByUserId: input.invitedByUserId,
        expiresAt,
        createdAt: new Date(),
      })
      .where(
        and(
          eq(orgInvitations.orgId, input.orgId),
          eq(orgInvitations.email, email),
          eq(orgInvitations.status, 'pending'),
        ),
      )
      .returning();
    if (refreshed) return refreshed;

    // ON CONFLICT rather than catching 23505: a unique violation aborts the
    // transaction, so a follow-up UPDATE in the catch block could never run.
    const [created] = await tx
      .insert(orgInvitations)
      .values({
        orgId: input.orgId,
        email,
        role,
        token,
        status: 'pending',
        invitedByUserId: input.invitedByUserId,
        expiresAt,
      })
      .onConflictDoNothing()
      .returning();
    if (created) return created;

    // A concurrent invite for the same (org, email) won: refresh that row.
    const [retry] = await tx
      .update(orgInvitations)
      .set({
        role,
        token,
        invitedByUserId: input.invitedByUserId,
        expiresAt,
        createdAt: new Date(),
      })
      .where(
        and(
          eq(orgInvitations.orgId, input.orgId),
          eq(orgInvitations.email, email),
          eq(orgInvitations.status, 'pending'),
        ),
      )
      .returning();
    if (!retry) throw new Error('failed to create invitation');
    return retry;
  });
}

/**
 * Pending AND un-expired invitations for an org, newest first. Accept attempts
 * persist `expired` for past-due rows, but listing still filters on expires_at
 * so a never-touched past-due pending row does not linger in the UI forever.
 */
export async function listPendingInvitations(
  orgId: string,
): Promise<OrgInvitation[]> {
  return db
    .select()
    .from(orgInvitations)
    .where(
      and(
        eq(orgInvitations.orgId, orgId),
        eq(orgInvitations.status, 'pending'),
        or(
          isNull(orgInvitations.expiresAt),
          gt(orgInvitations.expiresAt, new Date()),
        ),
      ),
    )
    .orderBy(desc(orgInvitations.createdAt));
}

/** The invited address behind a join-link token, while the invite can be accepted. */
export async function findUsableInvitation(
  token: string,
): Promise<{ email: string } | null> {
  const [row] = await db
    .select({ email: orgInvitations.email })
    .from(orgInvitations)
    .where(
      and(
        eq(orgInvitations.token, token),
        eq(orgInvitations.status, 'pending'),
        or(
          isNull(orgInvitations.expiresAt),
          gt(orgInvitations.expiresAt, new Date()),
        ),
      ),
    )
    .limit(1);
  return row ?? null;
}

async function joinOrgFromInvite(
  tx: Transaction,
  invite: OrgInvitation,
  userId: string,
): Promise<OrgMember> {
  if (!(await lockMembershipUser(tx, userId))) {
    throw new Error('user not found');
  }

  // Owners cannot join another team — their own workspace IS a team.
  const owned = await getOwnedOrganization(userId, tx);
  if (owned) {
    throw new InvitationError(
      'owners cannot join another team',
      'owner_cannot_join',
    );
  }

  // v1 policy: one active team membership per user, total. Re-accepting into
  // the SAME org stays idempotent; joining a SECOND team is rejected (content
  // rows carry no org stamps, so dual membership would let one team's
  // offboarding seize inventory built for the other).
  const [otherActive] = await tx
    .select({ id: orgMembers.id })
    .from(orgMembers)
    .where(
      and(
        eq(orgMembers.userId, userId),
        eq(orgMembers.status, 'active'),
        ne(orgMembers.orgId, invite.orgId),
      ),
    )
    .limit(1);
  if (otherActive) {
    throw new InvitationError(
      'user already belongs to another team',
      'already_in_team',
    );
  }

  let membership: OrgMember | undefined;
  try {
    [membership] = await tx
      .insert(orgMembers)
      .values({
        orgId: invite.orgId,
        userId,
        role: invite.role,
        status: 'active',
      })
      .onConflictDoUpdate({
        target: [orgMembers.orgId, orgMembers.userId],
        set: { role: invite.role, status: 'active', updatedAt: new Date() },
      })
      .returning();
  } catch (err) {
    // The `otherActive` guard above races a concurrent create-team / accept for
    // a DIFFERENT org: the partial unique index (user_id) WHERE status='active'
    // rejects the second active membership. Surface it as the typed
    // single-membership error rather than a raw 23505 (which the api layer would
    // map to a 500). onConflictDoUpdate only covers the (org_id, user_id) index.
    if (uniqueViolationConstraint(err) === 'org_members_one_active_per_user') {
      throw new InvitationError(
        'user already belongs to another team',
        'already_in_team',
      );
    }
    throw err;
  }
  // Internal inconsistency, not a user-addressable invitation state.
  if (!membership) throw new Error('failed to create membership');

  // Conditional accept: only the pending row with this exact token wins.
  // Serialize against revoke/refresh that already left pending (or rotated token).
  const [accepted] = await tx
    .update(orgInvitations)
    .set({ status: 'accepted', acceptedAt: new Date() })
    .where(
      and(
        eq(orgInvitations.id, invite.id),
        eq(orgInvitations.token, invite.token),
        eq(orgInvitations.status, 'pending'),
      ),
    )
    .returning();
  if (!accepted) {
    throw new InvitationError(
      'invitation is no longer pending',
      'invitation_not_pending',
    );
  }

  await tx
    .update(users)
    .set({ activeOrgId: invite.orgId })
    .where(eq(users.id, userId));
  await bumpWorkspaceAuthorityEpoch(tx, userId);

  return membership;
}

export interface AcceptInvitationOptions {
  /**
   * The org owner's seat allowance. When provided, the accept enforces it
   * ATOMICALLY: a pg_advisory_xact_lock keyed on the org id serializes
   * concurrent accepts, then active members are counted under the lock and
   * the join throws InvitationError('seat_limit_reached') when count + 1
   * would exceed the limit. Two simultaneous accepts of the last seat can
   * therefore never both land. Idempotent re-accepts by an already-active
   * member skip the check (no new seat consumed).
   */
  seatLimit?: number;
  /**
   * Target this exact invitation row instead of selecting by token. Used by
   * the auto-accept path so the invite it seat-checked is the invite it
   * accepts (closes the select-then-accept race against a fresher invite).
   * The token must still match the row (defence in depth).
   */
  invitationId?: string;
}

/**
 * Accept a pending invitation by token, joining the user to the org and
 * switching their active org. Uses claimPendingInvitation (row lock + exact
 * token/id identity). Email match is case-normalized (trim + lower). Rejects
 * if the user OWNS an org or is an active member of ANOTHER team (v1: one team
 * per user). Atomic + idempotent on (orgId, userId). Expired status commits
 * before the typed InvitationError is thrown. See AcceptInvitationOptions for
 * the atomic seat gate. Seat reconcile is enqueued in-transaction; external
 * provider calls stay post-commit.
 */
export async function acceptInvitation(
  input: {
    token: string;
    userId: string;
  },
  opts: AcceptInvitationOptions = {},
): Promise<OrgMember> {
  await reapWorkspaceMutationFence(input.userId);

  type AcceptTxResult =
    | { kind: 'joined'; membership: OrgMember; notify: boolean }
    | { kind: 'terminal'; reason: InvitationTransitionReason };

  const result = await db.transaction(async (tx): Promise<AcceptTxResult> => {
    await lockWorkspaceTransition(tx, input.userId);
    await assertNoOpenWorkspaceMutation(tx, input.userId);

    const claim = await claimPendingInvitation(tx, {
      token: input.token,
      invitationId: opts.invitationId,
    });

    if (!claim.ok) {
      // Idempotent replay: already-accepted invite for an active member of that
      // org returns the existing membership (typed, no double seat/outbox).
      if (claim.reason === 'accepted' && claim.invitation) {
        const [existing] = await tx
          .select()
          .from(orgMembers)
          .where(
            and(
              eq(orgMembers.orgId, claim.invitation.orgId),
              eq(orgMembers.userId, input.userId),
              eq(orgMembers.status, 'active'),
            ),
          )
          .limit(1);
        if (existing) {
          return { kind: 'joined', membership: existing, notify: false };
        }
      }
      // Expired (and other terminals with no further mutation) — return typed
      // result so the transaction commits (persisting expiry) before throw.
      return { kind: 'terminal', reason: claim.reason };
    }

    const invite = claim.invitation;

    const [u] = await tx
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, input.userId));
    // Internal inconsistency (session user row missing), not an invite state.
    if (!u) throw new Error('user not found');
    if (u.email.trim().toLowerCase() !== invite.email) {
      // Leave invite pending — throw rolls back nothing of value beyond locks.
      throw new InvitationError(
        'invitation email mismatch',
        'invitation_email_mismatch',
      );
    }

    if (opts.seatLimit != null) {
      // Serialize concurrent accepts for this org, then count under the lock.
      // READ COMMITTED means the count sees any accept that committed while we
      // waited, so exactly one of two racing accepts of the last seat wins.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${invite.orgId}))`,
      );
      const [alreadyActive] = await tx
        .select({ id: orgMembers.id })
        .from(orgMembers)
        .where(
          and(
            eq(orgMembers.orgId, invite.orgId),
            eq(orgMembers.userId, input.userId),
            eq(orgMembers.status, 'active'),
          ),
        );
      if (!alreadyActive) {
        const active = await countActiveMembers(invite.orgId, tx);
        if (active + 1 > opts.seatLimit) {
          throw new InvitationError(
            'team seat limit reached',
            'seat_limit_reached',
          );
        }
      }
    }

    const membership = await joinOrgFromInvite(tx, invite, input.userId);
    return { kind: 'joined', membership, notify: true };
  });

  if (result.kind === 'terminal') {
    throw invitationTransitionError(result.reason);
  }

  const membership = result.membership;

  // Best-effort, POST-COMMIT: tell the org owner a member joined. Runs outside
  // the transaction so a notification failure can never roll back the join.
  // notifyOrgOwner never throws; we skip when the joiner IS the owner (owners
  // don't self-notify — though joinOrgFromInvite already rejects owner-joins,
  // this guard keeps the intent explicit and future-proof). Skip on pure replay.
  if (result.notify) {
    try {
      const [org] = await db
        .select({ ownerUserId: organizations.ownerUserId })
        .from(organizations)
        .where(eq(organizations.id, membership.orgId));
      if (org && org.ownerUserId !== input.userId) {
        const name = await resolveMemberDisplayName(input.userId);
        if (name) {
          await notifyOrgOwner(membership.orgId, 'member_joined', { name });
        }
      }
    } catch (err) {
      console.error('acceptInvitation notify failed', {
        orgId: membership.orgId,
        err,
      });
    }
  }

  return membership;
}

/**
 * Accept the MOST RECENT pending, non-expired invitation matching `email`.
 * Returns the membership if one was joined, else null. Expired candidates are
 * flipped to 'expired' and skipped.
 *
 * SEAT-BILLING WARNING: this raw path takes NO `seatLimit` and runs NO seat
 * gate or seat-quantity sync. In production, signup auto-join goes through
 * `autoAcceptPendingInvitation` (apps/web/src/lib/team-join.ts), which enforces
 * the atomic seat gate AND fires the post-commit `syncSeatQuantityForOrg` hook.
 * This function is reachable only from tests today. Do NOT wire it to any
 * production signup path without (a) passing a `seatLimit` through to
 * `acceptInvitation`'s advisory-lock gate and (b) adding the same post-commit
 * seat-sync hook. Otherwise it silently bypasses the seat cap and under-bills.
 */
export async function acceptMostRecentPendingInvitationByEmail(input: {
  email: string;
  userId: string;
}): Promise<OrgMember | null> {
  const email = input.email.trim().toLowerCase();
  await reapWorkspaceMutationFence(input.userId);
  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, input.userId);
    await assertNoOpenWorkspaceMutation(tx, input.userId);
    const candidates = await tx
      .select({
        id: orgInvitations.id,
        token: orgInvitations.token,
      })
      .from(orgInvitations)
      .where(
        and(
          eq(orgInvitations.email, email),
          eq(orgInvitations.status, 'pending'),
        ),
      )
      .orderBy(desc(orgInvitations.createdAt));

    for (const candidate of candidates) {
      // Same claim primitive as manual accept / auto-accept: exact id+token,
      // row lock, persist expiry without throwing.
      const claim = await claimPendingInvitation(tx, {
        invitationId: candidate.id,
        token: candidate.token,
      });
      if (!claim.ok) {
        if (claim.reason === 'expired') continue;
        continue;
      }
      return joinOrgFromInvite(tx, claim.invitation, input.userId);
    }
    return null;
  });
}

export async function listMembers(orgId: string): Promise<OrgMember[]> {
  return db
    .select()
    .from(orgMembers)
    .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.status, 'active')))
    .orderBy(orgMembers.createdAt);
}

/**
 * Team-owned, member-assigned work that can still spend credits or drive
 * provider jobs. Used to block Agent→Viewer demotion until Managers reassign
 * or deactivate that work (design ROLE-01 / §3.3).
 *
 * Call only inside the same transaction that already holds the member's
 * workspace-transition lock so create/reassign paths cannot TOCTOU this check.
 */
export async function hasActiveSpendProducingTeamWork(
  tx: Transaction,
  orgId: string,
  userId: string,
): Promise<boolean> {
  const rows = await tx.execute<{ hasWork: boolean }>(sql`
    SELECT (
      EXISTS (
        SELECT 1 FROM listings
        WHERE org_id = ${orgId}::uuid
          AND user_id = ${userId}::uuid
          AND status IN ('draft', 'active', 'pending', 'held')
      )
      OR EXISTS (
        SELECT 1 FROM videos
        WHERE org_id = ${orgId}::uuid
          AND user_id = ${userId}::uuid
          AND status IN ('queued', 'processing')
      )
      OR EXISTS (
        SELECT 1 FROM listing_imports
        WHERE org_id = ${orgId}::uuid
          AND user_id = ${userId}::uuid
          AND status = 'pending'
      )
      OR EXISTS (
        SELECT 1 FROM marketing_generation_locks
        WHERE org_id = ${orgId}::uuid
          AND user_id = ${userId}::uuid
      )
    ) AS "hasWork"
  `);
  return rows[0]?.hasWork === true;
}

export async function changeMemberRole(input: {
  orgId: string;
  userId: string;
  role: OrgRole;
  /**
   * Acting user for RBAC — required. Promotion and demotion of managers stay
   * owner-only under the membership row lock even if a higher layer forgets
   * the gate (AI-14 / prelaunch H2/M1). Every production and test caller must
   * pass the real actor; omit-and-bypass is not supported.
   */
  actorUserId: string;
}): Promise<void> {
  await reapWorkspaceMutationFence(input.userId);
  await db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, input.userId);
    await assertNoOpenWorkspaceMutation(tx, input.userId);
    await lockMembershipUser(tx, input.userId);
    const [org] = await tx
      .select({ ownerUserId: organizations.ownerUserId })
      .from(organizations)
      .where(eq(organizations.id, input.orgId))
      .for('update');
    if (!org) throw new OrgError('organization not found', 'org_not_found');
    if (org.ownerUserId === input.userId) {
      throw new OrgError(
        "the owner's role can't be changed",
        'cannot_change_owner',
      );
    }
    // Lock the membership before the active-work predicate so role changes and
    // reassignment serialize on the same workspace-transition lock family.
    const [membership] = await tx
      .select({ role: orgMembers.role })
      .from(orgMembers)
      .where(
        and(
          eq(orgMembers.orgId, input.orgId),
          eq(orgMembers.userId, input.userId),
          eq(orgMembers.status, 'active'),
        ),
      )
      .for('update');
    if (!membership) {
      throw new OrgError('not a member of this organization', 'not_a_member');
    }
    // M1 / promotion: only the org owner may mint or demote managers. Checked
    // under the membership row lock so a concurrent role flip cannot sneak a
    // peer-manager demotion past a stale pre-read. (AI-14 / prelaunch H2/M1.)
    const isOwner = input.actorUserId === org.ownerUserId;
    if (!isOwner && (input.role === 'manager' || membership.role === 'manager')) {
      throw new OrgError(
        'only the team owner can add or change managers',
        'owner_only',
      );
    }
    if (membership.role === 'agent' && input.role === 'viewer') {
      if (await hasActiveSpendProducingTeamWork(tx, input.orgId, input.userId)) {
        throw new OrgError(
          'reassign or deactivate active Team work before changing Agent to Viewer',
          'active_team_work',
        );
      }
    }
    const updated = await tx
      .update(orgMembers)
      .set({ role: input.role, updatedAt: new Date() })
      .where(
        and(
          eq(orgMembers.orgId, input.orgId),
          eq(orgMembers.userId, input.userId),
          eq(orgMembers.status, 'active'),
        ),
      )
      .returning({ id: orgMembers.id });
    if (updated.length === 0) {
      throw new OrgError('not a member of this organization', 'not_a_member');
    }
    await bumpWorkspaceAuthorityEpoch(tx, input.userId);
  });
}

export async function setMemberCaps(input: {
  orgId: string;
  userId: string;
  caps: MemberCaps;
  /**
   * Acting user for RBAC — required. A non-owner manager cannot uncap
   * themselves even if a higher layer forgets the gate (prelaunch H2). Every
   * production and test caller must pass the real actor; omit-and-bypass is
   * not supported.
   */
  actorUserId: string;
}): Promise<void> {
  // The owner has no caps: their allowance IS the plan. Reject before touching
  // the row so a manager (or the owner themselves) can never throttle the owner.
  const [org] = await db
    .select({ ownerUserId: organizations.ownerUserId })
    .from(organizations)
    .where(eq(organizations.id, input.orgId));
  if (!org) throw new OrgError('organization not found', 'org_not_found');
  if (org.ownerUserId === input.userId) {
    throw new OrgError("the owner's caps can't be set", 'owner_cap_forbidden');
  }
  // H2: non-owner managers must not set their own caps (null = uncapped drains
  // the shared org credit pool). Owner self-cap is already owner_cap_forbidden.
  if (
    input.actorUserId === input.userId &&
    input.actorUserId !== org.ownerUserId
  ) {
    throw new OrgError(
      "managers can't set their own caps",
      'cannot_cap_self',
    );
  }
  const patch: Partial<typeof orgMembers.$inferInsert> = {
    updatedAt: new Date(),
  };
  if ('video' in input.caps) patch.monthlyVideoCap = input.caps.video ?? null;
  if ('message' in input.caps)
    patch.monthlyMessageCap = input.caps.message ?? null;
  if ('touchup' in input.caps)
    patch.monthlyTouchupCap = input.caps.touchup ?? null;
  const updated = await db
    .update(orgMembers)
    .set(patch)
    .where(
      and(
        eq(orgMembers.orgId, input.orgId),
        eq(orgMembers.userId, input.userId),
        eq(orgMembers.status, 'active'),
      ),
    )
    .returning({ id: orgMembers.id });
  // Honest mutation: a foreign/unknown/removed user id must error, not silently
  // no-op. Scope to ACTIVE members so caps can never touch a removed row.
  if (updated.length === 0) {
    throw new OrgError('not a member of this organization', 'not_a_member');
  }
}

/** Best-effort owner notification shared by every member departure path. */
export async function notifyMemberLeft(
  orgId: string,
  userId: string,
): Promise<void> {
  try {
    const name = await resolveMemberDisplayName(userId);
    if (name) await notifyOrgOwner(orgId, 'member_left', { name });
  } catch (err) {
    console.error('member-left notify failed', { orgId, err });
  }
}

/**
 * @internal Legacy setup helper for tests that need historical removed-member
 * fixtures. Production offboarding must use offboardOrganizationMember.
 */
export async function unsafeRemoveMemberForTests(input: {
  orgId: string;
  userId: string;
}): Promise<void> {
  await reapWorkspaceMutationFence(input.userId);
  const [org] = await db
    .select({ ownerUserId: organizations.ownerUserId })
    .from(organizations)
    .where(eq(organizations.id, input.orgId));
  if (!org) throw new OrgError('organization not found', 'org_not_found');
  if (org.ownerUserId === input.userId) {
    throw new OrgError("the owner can't be removed", 'cannot_remove_owner');
  }
  await db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, input.userId);
    await assertNoOpenWorkspaceMutation(tx, input.userId);
    await lockMembershipUser(tx, input.userId);
    const updated = await tx
      .update(orgMembers)
      .set({ status: 'removed', updatedAt: new Date() })
      .where(
        and(
          eq(orgMembers.orgId, input.orgId),
          eq(orgMembers.userId, input.userId),
        ),
      )
      .returning({ id: orgMembers.id });
    // Honest mutation: removing a non-member must error, not silently no-op.
    if (updated.length === 0) {
      throw new OrgError('not a member of this organization', 'not_a_member');
    }
    await tx
      .update(users)
      .set({ activeOrgId: null })
      .where(
        and(eq(users.id, input.userId), eq(users.activeOrgId, input.orgId)),
      );
    await bumpWorkspaceAuthorityEpoch(tx, input.userId);
  });

  // Best-effort, POST-COMMIT: tell the owner a member left. The owner can never
  // be the removed user (guarded above with cannot_remove_owner), so no
  // self-notify check is needed. notifyOrgOwner never throws.
  await notifyMemberLeft(input.orgId, input.userId);
}

/**
 * Self-service leave. Mirrors removeMember semantics (soft-remove + clear the
 * active-org pointer) but is initiated by the member themselves. The owner can
 * never leave — their workspace IS the team (disband is a future flow).
 */
export async function unsafeLeaveOrganizationForTests(input: {
  orgId: string;
  userId: string;
}): Promise<void> {
  await reapWorkspaceMutationFence(input.userId);
  const [org] = await db
    .select({ ownerUserId: organizations.ownerUserId })
    .from(organizations)
    .where(eq(organizations.id, input.orgId));
  if (!org) throw new OrgError('organization not found', 'org_not_found');
  if (org.ownerUserId === input.userId) {
    throw new OrgError(
      "the owner can't leave their own team",
      'owner_cannot_leave',
    );
  }
  await db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, input.userId);
    await assertNoOpenWorkspaceMutation(tx, input.userId);
    await lockMembershipUser(tx, input.userId);
    const updated = await tx
      .update(orgMembers)
      .set({ status: 'removed', updatedAt: new Date() })
      .where(
        and(
          eq(orgMembers.orgId, input.orgId),
          eq(orgMembers.userId, input.userId),
          eq(orgMembers.status, 'active'),
        ),
      )
      .returning({ id: orgMembers.id });
    if (updated.length === 0) {
      throw new OrgError(
        'not an active member of this organization',
        'not_a_member',
      );
    }
    await tx
      .update(users)
      .set({ activeOrgId: null })
      .where(
        and(eq(users.id, input.userId), eq(users.activeOrgId, input.orgId)),
      );
    await bumpWorkspaceAuthorityEpoch(tx, input.userId);
  });

  // Best-effort, POST-COMMIT: tell the owner a member left. The leaver is never
  // the owner (owner_cannot_leave guard above). notifyOrgOwner never throws.
  await notifyMemberLeft(input.orgId, input.userId);
}

/** All orgs a user is an active member of (for the org switcher). */
export async function listMembershipsForUser(
  userId: string,
): Promise<Array<{ org: Organization; role: OrgRole }>> {
  const rows = await db
    .select({ org: organizations, role: orgMembers.role })
    .from(orgMembers)
    .innerJoin(organizations, eq(organizations.id, orgMembers.orgId))
    .where(and(eq(orgMembers.userId, userId), eq(orgMembers.status, 'active')))
    .orderBy(organizations.createdAt);
  return rows.map((r) => ({ org: r.org, role: r.role }));
}

/**
 * Switch the user's active org. Pass null to return to solo mode.
 *
 * Owners are pinned to the org they own: they cannot switch to Personal or to
 * another org (their workspace IS the team). Members may switch Personal <-> any
 * org they're an active member of. Verifies membership when an org id is given.
 */
export async function setActiveOrg(input: {
  userId: string;
  orgId: string | null;
}): Promise<void> {
  await reapWorkspaceMutationFence(input.userId);
  await db.transaction(async (tx) => {
    // Serialize workspace switches with membership lifecycle mutations. The
    // user row is the first lock in both paths; authorization below therefore
    // observes membership only after any in-flight remove/leave has committed.
    await lockWorkspaceTransition(tx, input.userId);
    await assertNoOpenWorkspaceMutation(tx, input.userId);
    await lockMembershipUser(tx, input.userId);

    const owned = await getOwnedOrganization(input.userId, tx);
    if (owned) {
      if (input.orgId !== owned.id) {
        throw new OrgError(
          'owners cannot switch away from their own team',
          'owner_cannot_switch',
        );
      }
      // No-op: owner already pinned to their org, but keep it authoritative.
      await tx
        .update(users)
        .set({ activeOrgId: owned.id })
        .where(eq(users.id, input.userId));
      await bumpWorkspaceAuthorityEpoch(tx, input.userId);
      return;
    }

    if (input.orgId) {
      const [m] = await tx
        .select({ id: orgMembers.id })
        .from(orgMembers)
        .where(
          and(
            eq(orgMembers.orgId, input.orgId),
            eq(orgMembers.userId, input.userId),
            eq(orgMembers.status, 'active'),
          ),
        );
      if (!m) {
        throw new OrgError(
          'not an active member of that organization',
          'not_a_member',
        );
      }
    }
    await tx
      .update(users)
      .set({ activeOrgId: input.orgId })
      .where(eq(users.id, input.userId));
    await bumpWorkspaceAuthorityEpoch(tx, input.userId);
  });
}

/**
 * The brand text to stamp on a user's generated videos/posts. A member of a
 * brokerage inherits the COMPANY brand (organizations.brand_name) so the whole
 * team's output is consistent; falls back to the user's personal brandName, then
 * null. Uses getOrgContext so a stale active-org pointer can never leak another
 * org's brand. Solo users / un-branded orgs get exactly today's value.
 */
export async function resolveBrandName(userId: string): Promise<string | null> {
  const ctx = await getOrgContext(userId);
  const orgBrand = safeBrandName(ctx?.org.brandName);
  if (orgBrand) return orgBrand;
  const [u] = await db
    .select({ brandName: users.brandName })
    .from(users)
    .where(eq(users.id, userId));
  return safeBrandName(u?.brandName);
}

/**
 * Resolve the brand LOGO object key for a user's generated media.
 *
 * Mirrors resolveBrandName's precedence so the wordmark and the logo never
 * disagree on one video: a member of a BRANDED org ships the company logo (the
 * owner's uploaded asset, since organizations carries brand_name but no logo
 * column of its own), and everyone else ships their personal logo. Returns null
 * when nothing is uploaded, which every renderer already treats as "no logo".
 */
export async function resolveBrandLogoKey(
  userId: string,
): Promise<string | null> {
  const ctx = await getOrgContext(userId);
  const orgBrand = safeBrandName(ctx?.org.brandName);
  const sourceUserId = orgBrand ? ctx!.org.ownerUserId : userId;
  const [u] = await db
    .select({ brandLogoR2Key: users.brandLogoR2Key })
    .from(users)
    .where(eq(users.id, sourceUserId));
  return u?.brandLogoR2Key ?? null;
}

/**
 * Revoke a pending invitation (manager action). Uses the same claim primitive
 * as accept (row lock + conditional status update). Returns a typed result so
 * callers can report when acceptance already won the race.
 */
export async function revokeInvitation(input: {
  orgId: string;
  invitationId: string;
}): Promise<InvitationTransitionResult> {
  return db.transaction(async (tx) => {
    const claim = await claimPendingInvitation(tx, {
      invitationId: input.invitationId,
      orgId: input.orgId,
    });
    if (!claim.ok) return claim;

    const [revoked] = await tx
      .update(orgInvitations)
      .set({ status: 'revoked' })
      .where(
        and(
          eq(orgInvitations.id, claim.invitation.id),
          eq(orgInvitations.orgId, input.orgId),
          eq(orgInvitations.status, 'pending'),
        ),
      )
      .returning();
    if (!revoked) {
      return { ok: false, reason: 'stale_token' };
    }
    return { ok: true, invitation: revoked };
  });
}

'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { and } from 'drizzle-orm';
import {
  acceptInvitation,
  changeMemberRole,
  countActiveMembers,
  createOrganization,
  db,
  getOrgContext,
  getSetting,
  InvitationError,
  inviteToOrganization,
  offboardOrganizationMember,
  OrgError,
  organizations,
  orgInvitations,
  orgMembers,
  revokeInvitation,
  setActiveOrg,
  setMemberAvailability,
  setMemberCaps,
  validateBrandName,
  validateCompanyName,
} from '@reeltor/db';
import { appLink, notifyInvitation } from '@reeltor/storage-notify/notify';
import { UnauthenticatedError } from '@/lib/ensure-user';
import { resolveActorOrFail } from '@/lib/action-auth';
import { notifyViewingsCancelled } from '@/lib/cancel-listing-viewings';
import { env } from '@/env';
import { seatCapForOwner } from '@/lib/team-join';
import { maxTeamMembers } from '@/lib/team-policy';
import {
  assertNotViewer,
  ForbiddenError,
  requireManager,
  ViewerReadOnlyError,
} from '@/lib/org-context';

/** Every team action returns this shape; the UI (Stage 3) i18ns `error`. */
export interface ActionResult {
  ok: boolean;
  /** Typed error code (never user-facing copy). */
  error?: string;
  /** Shareable invite link token returned by `invite`, for manual delivery. */
  inviteToken?: string;
  /**
   * Whether the invitation email actually went out (Resend configured AND the
   * send succeeded). False when Resend is unconfigured (`skipped: 'no_client'`)
   * or the send threw. Lets the UI avoid claiming "we emailed a join link" when
   * only the manual copy-link path is available. Undefined for non-invite
   * actions.
   */
  emailSent?: boolean;
}

const roleSchema = z.enum(['manager', 'agent', 'viewer']);

function fail(error: string): ActionResult {
  return { ok: false, error };
}

/**
 * `requireManager()` as a typed ActionResult failure instead of a throw.
 *
 * The reachable case is a manager demoted (or removed) while their Team page
 * is still open: the next click would otherwise hit an unhandled
 * ForbiddenError and render an error digest instead of the localized
 * "You don't have permission to do that." A stale session (deleted user row)
 * throws UnauthenticatedError from the same call for the same reason.
 * Anything else is re-thrown so Sentry still sees it.
 */
async function managerOrFail(): Promise<
  | { ok: true; ctx: Awaited<ReturnType<typeof requireManager>> }
  | { ok: false; result: ActionResult }
> {
  try {
    return { ok: true, ctx: await requireManager() };
  } catch (err) {
    if (err instanceof UnauthenticatedError) {
      return { ok: false, result: fail('unauthorized') };
    }
    if (err instanceof ForbiddenError) {
      return { ok: false, result: fail('forbidden') };
    }
    throw err;
  }
}

/**
 * Create a brokerage; the caller becomes its permanent manager/owner. Gated to
 * an ACTIVE plan whose seat allowance exceeds one (solo cannot form a team).
 * The conservative seat placeholder lives in plan-allowances.ts.
 */
export async function createTeamAction(input: { name: string }): Promise<ActionResult> {
  let name: string;
  try {
    name = validateCompanyName(input.name);
  } catch (err) {
    if (err instanceof OrgError) return fail(err.code);
    throw err;
  }
  const actor = await resolveActorOrFail();
  if (!actor.ok) return fail(actor.error);
  const user = actor.user;
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) return fail('viewer_read_only');
    throw err;
  }

  try {
    await createOrganization({ ownerUserId: user.id, name });
  } catch (err) {
    if (err instanceof OrgError) return fail(err.code);
    throw err;
  }
  revalidatePath('/[locale]/app/team', 'page');
  revalidatePath('/[locale]/app', 'layout');
  return { ok: true };
}

/**
 * Update the owned org's public name and video brand name. OWNER-ONLY: only the
 * org owner may edit the company profile (managers/agents/viewers cannot). The
 * brand name is stamped on every team member's generated videos/posts (see
 * resolveBrandName). `name` must stay non-empty; an empty brandName clears it to
 * NULL (members then fall back to their personal brand).
 */
export async function updateOrgProfileAction(input: {
  name: string;
  brandName?: string | null;
}): Promise<ActionResult> {
  let name: string;
  let brandName: string | null;
  try {
    name = validateCompanyName(input.name);
    brandName = validateBrandName(input.brandName);
  } catch (err) {
    if (err instanceof OrgError) return fail(err.code);
    throw err;
  }

  const manager = await managerOrFail();
  if (!manager.ok) return manager.result;
  const { user, org } = manager.ctx;
  // Owner-only: managers who are not the owner cannot rebrand the company.
  if (user.id !== org.org.ownerUserId) return fail('owner_only');
  // Defence in depth: a viewer can never reach requireManager (they aren't a
  // manager), but keep the read-only guard explicit for this write path.
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) return fail('forbidden');
    throw err;
  }

  try {
    await db
      .update(organizations)
      .set({
        name,
        brandName,
        updatedAt: new Date(),
      })
      .where(eq(organizations.id, org.org.id));
  } catch (err) {
    if (err instanceof OrgError) return fail(err.code);
    throw err;
  }
  revalidatePath('/[locale]/app/team', 'page');
  revalidatePath('/[locale]/app', 'layout');
  return { ok: true };
}

/**
 * Owner-only: flip lead / client visibility for the whole org.
 * Values: 'org' (default, managers see everyone) or 'assigned' (each member
 * only sees their own rows; unowned rows stay visible).
 */
export async function setVisibilityAction(
  formData: FormData,
): Promise<ActionResult> {
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) return fail('forbidden');
    throw err;
  }
  const leadVisibility = String(formData.get('leadVisibility') ?? '');
  const clientVisibility = String(formData.get('clientVisibility') ?? '');
  if (
    (leadVisibility !== 'org' && leadVisibility !== 'assigned') ||
    (clientVisibility !== 'org' && clientVisibility !== 'assigned')
  ) {
    return fail('invalid_input');
  }
  const actor = await resolveActorOrFail();
  if (!actor.ok) return fail('unauthorized');
  const ctx = await getOrgContext(actor.user.id);
  if (!ctx || actor.user.id !== ctx.org.ownerUserId) return fail('owner_only');

  await db
    .update(organizations)
    .set({
      leadVisibility,
      clientVisibility,
      updatedAt: new Date(),
    })
    .where(eq(organizations.id, ctx.org.id));
  revalidatePath('/[locale]/app/team', 'page');
  revalidatePath('/[locale]/app/leads', 'page');
  revalidatePath('/[locale]/app/inbox', 'page');
  return { ok: true };
}

export async function inviteMemberAction(input: {
  email: string;
  role?: 'agent' | 'viewer' | 'manager';
}): Promise<ActionResult> {
  const parsed = z
    .object({ email: z.string().email(), role: roleSchema.optional() })
    .safeParse(input);
  if (!parsed.success) return fail('invalid_input');
  const manager = await managerOrFail();
  if (!manager.ok) return manager.result;
  const { user, org } = manager.ctx;

  // Manager powers are locked to the OWNER: only the owner may invite another
  // manager. Any non-owner manager inviting a peer manager is rejected. Agent
  // and viewer invites stay open to any manager.
  const isOwner = user.id === org.org.ownerUserId;
  if (parsed.data.role === 'manager' && !isOwner) return fail('owner_only');

  try {
    const seats = maxTeamMembers();
    const active = await countActiveMembers(org.org.id);
    if (active + 1 > seats) {
      return fail('seat_limit_reached');
    }

    const invite = await inviteToOrganization({
      orgId: org.org.id,
      email: parsed.data.email,
      role: parsed.data.role ?? 'agent',
      invitedByUserId: user.id,
    });

    // Email the invitee a join link. BEST-EFFORT: the manual copy-link is the
    // guaranteed path, so a send failure (Resend down / unconfigured) must NEVER
    // fail the invite. We wrap in try/catch, log a warning, and always return the
    // token. Invitee locale is unknown (no user row yet), so we best-effort the
    // acting manager's locale, else the app default. Inviter name is the acting
    // user's display name (Auth.js `name`), with a per-locale fallback in the
    // builder when null. The join URL base + locale-prefixing matches the
    // sign-in link (appLink over env.APP_URL).
    //
    // We record whether the email ACTUALLY went out and return it as
    // `emailSent`. notifyInvitation resolves { sent:false, skipped:'no_client' }
    // WITHOUT throwing when Resend is unconfigured, so a bare try/catch cannot
    // tell "delivered" from "silently skipped". Surfacing emailSent lets the UI
    // stop claiming "we emailed a join link" when only the copy-link works.
    let emailSent = false;
    try {
      const locale = user.locale ?? null;
      const appUrl =
        (await getSetting('APP_URL').catch(() => null))?.trim() || env.APP_URL;
      const joinUrl = appLink(appUrl, locale, `/app/team/join?token=${invite.token}`);
      const notifyResult = await notifyInvitation({
        to: invite.email,
        orgName: org.org.name,
        inviterName: user.name,
        role: invite.role,
        joinUrl,
        locale,
      });
      // The log provider only prints the link on the server: nobody got an email.
      emailSent = notifyResult.sent && notifyResult.provider !== 'log';
      if (!notifyResult.sent) {
        // eslint-disable-next-line no-console
        console.warn('[team] invitation email not sent (best-effort)', {
          orgId: org.org.id,
          reason: notifyResult.skipped ?? 'unknown',
        });
      }
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('[team] invitation email send failed (best-effort)', {
        orgId: org.org.id,
        err: err instanceof Error ? err.message : String(err),
      });
    }

    revalidatePath('/[locale]/app/team', 'page');
    return { ok: true, inviteToken: invite.token, emailSent };
  } catch (err) {
    if (err instanceof OrgError) return fail(err.code);
    if (err instanceof ForbiddenError) return fail('forbidden');
    throw err;
  }
}

export async function changeRoleAction(input: {
  userId: string;
  role: 'manager' | 'agent' | 'viewer';
}): Promise<ActionResult> {
  const parsed = z.object({ userId: z.string().guid(), role: roleSchema }).safeParse(input);
  if (!parsed.success) return fail('invalid_input');
  const manager = await managerOrFail();
  if (!manager.ok) return manager.result;
  const { user, org } = manager.ctx;
  if (parsed.data.userId === org.org.ownerUserId) return fail('cannot_change_owner');
  // Minting a new manager is an owner-only power. A non-owner manager may still
  // move members between agent and viewer, but cannot promote a peer to manager.
  const isOwner = user.id === org.org.ownerUserId;
  if (parsed.data.role === 'manager' && !isOwner) return fail('owner_only');
  // M1: demoting a peer manager is also owner-only. Without this a manager can
  // demote every peer and make themselves the sole manager (admin lockout).
  // Load the target's current role before the write so the gate cannot race a
  // concurrent promotion (db layer re-checks under row lock with actorUserId).
  if (!isOwner) {
    const [target] = await db
      .select({ role: orgMembers.role })
      .from(orgMembers)
      .where(
        and(
          eq(orgMembers.orgId, org.org.id),
          eq(orgMembers.userId, parsed.data.userId),
          eq(orgMembers.status, 'active'),
        ),
      );
    if (!target) return fail('not_a_member');
    if (target.role === 'manager') return fail('owner_only');
  }
  try {
    await changeMemberRole({
      orgId: org.org.id,
      userId: parsed.data.userId,
      role: parsed.data.role,
      actorUserId: user.id,
    });
  } catch (err) {
    if (err instanceof OrgError) return fail(err.code);
    throw err;
  }
  revalidatePath('/[locale]/app/team', 'page');
  return { ok: true };
}

/**
 * Flip lead availability for a team member. Agents may only toggle themselves;
 * managers may toggle any active member. Used by the Team page form and (via
 * the DB helper) the WhatsApp /away and /back commands.
 */
export async function setAvailabilityAction(
  formData: FormData,
): Promise<ActionResult> {
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) return fail('forbidden');
    throw err;
  }
  const userId = String(formData.get('userId') ?? '');
  const acceptingRaw = String(formData.get('acceptingLeads') ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(userId)) return fail('invalid_input');
  if (acceptingRaw !== 'true' && acceptingRaw !== 'false') {
    return fail('invalid_input');
  }
  const acceptingLeads = acceptingRaw === 'true';

  const actor = await resolveActorOrFail();
  if (!actor.ok) return fail('unauthorized');
  const ctx = await getOrgContext(actor.user.id);
  if (!ctx || ctx.role === 'viewer') return fail('forbidden');

  // Agents can only flip their own flag; managers can flip anyone.
  if (ctx.role === 'agent' && userId !== actor.user.id) return fail('forbidden');

  try {
    await setMemberAvailability({
      orgId: ctx.org.id,
      userId,
      acceptingLeads,
    });
  } catch (err) {
    if (err instanceof OrgError) return fail(err.code);
    throw err;
  }
  revalidatePath('/[locale]/app/team', 'page');
  return { ok: true };
}

export async function setCapsAction(input: {
  userId: string;
  video?: number | null;
  message?: number | null;
  touchup?: number | null;
}): Promise<ActionResult> {
  const num = z.number().int().min(0).nullable().optional();
  const parsed = z
    .object({
      userId: z.string().guid(),
      video: num,
      message: num,
      touchup: num,
    })
    .safeParse(input);
  if (!parsed.success) return fail('invalid_input');
  const manager = await managerOrFail();
  if (!manager.ok) return manager.result;
  const { user, org } = manager.ctx;
  // Nobody caps the owner: their allowance IS the plan. Reject before the write
  // (the db layer enforces this too, defence in depth).
  if (parsed.data.userId === org.org.ownerUserId) return fail('owner_cap_forbidden');
  // H2: a non-owner manager sits inside their own governance boundary and must
  // not raise/clear their own caps (null = uncapped drains the shared pool).
  // The owner is already blocked above; this only hits non-owner managers.
  if (parsed.data.userId === user.id && user.id !== org.org.ownerUserId) {
    return fail('cannot_cap_self');
  }
  try {
    await setMemberCaps({
      orgId: org.org.id,
      userId: parsed.data.userId,
      actorUserId: user.id,
      caps: {
        video: parsed.data.video,
        message: parsed.data.message,
        touchup: parsed.data.touchup,
      },
    });
    revalidatePath('/[locale]/app/team', 'page');
    return { ok: true };
  } catch (err) {
    if (err instanceof OrgError) return fail(err.code);
    if (err instanceof ForbiddenError) return fail('forbidden');
    throw err;
  }
}

/** Remove a member; optionally first reassign all their work to another member. */
export async function removeMemberAction(input: {
  userId: string;
  reassignToUserId?: string;
}): Promise<ActionResult> {
  const parsed = z
    .object({
      userId: z.string().guid(),
      reassignToUserId: z.string().guid().optional(),
    })
    .safeParse(input);
  if (!parsed.success) return fail('invalid_input');
  const manager = await managerOrFail();
  if (!manager.ok) return manager.result;
  const { user, org } = manager.ctx;
  if (parsed.data.userId === org.org.ownerUserId) return fail('cannot_remove_owner');
  // M1: removing a peer manager is owner-only, same as demoting one. Removal is
  // strictly more destructive, so without this a manager could delete every
  // peer and become the sole manager. offboardOrganizationMember re-checks
  // under the membership row lock; this pre-read only exists so the UI gets the
  // localized `owner_only` instead of a generic failure. Self-removal is exempt
  // because the db layer treats it as a self-leave and always allows it.
  const isOwner = user.id === org.org.ownerUserId;
  if (!isOwner && parsed.data.userId !== user.id) {
    const [target] = await db
      .select({ role: orgMembers.role })
      .from(orgMembers)
      .where(
        and(
          eq(orgMembers.orgId, org.org.id),
          eq(orgMembers.userId, parsed.data.userId),
          eq(orgMembers.status, 'active'),
        ),
      );
    if (!target) return fail('not_a_member');
    if (target.role === 'manager') return fail('owner_only');
  }
  try {
    await offboardOrganizationMember({
      orgId: org.org.id,
      memberUserId: parsed.data.userId,
      actorUserId: user.id,
      targetUserId: parsed.data.reassignToUserId,
      onViewingsCancelled: (cancelled, tx) =>
        notifyViewingsCancelled(tx, cancelled, 'agent'),
    });
  } catch (err) {
    if (err instanceof OrgError) return fail(err.code);
    throw err;
  }
  revalidatePath('/[locale]/app/team', 'page');
  return { ok: true };
}

export async function revokeInviteAction(input: { inviteId: string }): Promise<ActionResult> {
  const parsed = z.object({ inviteId: z.string().guid() }).safeParse(input);
  if (!parsed.success) return fail('invalid_input');
  const manager = await managerOrFail();
  if (!manager.ok) return manager.result;
  const { org } = manager.ctx;
  // Shared claim/transition primitive (row lock + conditional pending update).
  // Scoped to this manager's org. Idempotent when already terminal.
  const result = await revokeInvitation({
    orgId: org.org.id,
    invitationId: parsed.data.inviteId,
  });
  if (!result.ok && result.reason === 'not_found') {
    return fail('invitation_not_found');
  }
  // accepted/revoked/expired: accept may have won the race — still OK for UI.
  revalidatePath('/[locale]/app/team', 'page');
  return { ok: true };
}

/** Switch the active org (null = back to personal/solo). */
export async function switchActiveOrgAction(input: {
  orgId: string | null;
}): Promise<ActionResult> {
  const parsed = z.object({ orgId: z.string().guid().nullable() }).safeParse(input);
  if (!parsed.success) return fail('invalid_input');
  const actor = await resolveActorOrFail();
  if (!actor.ok) return fail(actor.error);
  const user = actor.user;
  try {
    await setActiveOrg({ userId: user.id, orgId: parsed.data.orgId });
  } catch (err) {
    if (err instanceof OrgError) return fail(err.code);
    throw err;
  }
  revalidatePath('/[locale]/app', 'layout');
  return { ok: true };
}

/** Self-service accept of an invitation by token (used by the join page). */
export async function acceptInviteAction(input: { token: string }): Promise<ActionResult> {
  const parsed = z.object({ token: z.string().min(1) }).safeParse(input);
  if (!parsed.success) return fail('invalid_input');
  const actor = await resolveActorOrFail();
  if (!actor.ok) return fail(actor.error);
  const user = actor.user;

  // Seat gate at accept time: re-read the invitation's org owner + seat cap so
  // an invite created while a seat was free cannot over-fill a shrunken plan.
  // The check below is a fast-path courtesy; the AUTHORITATIVE gate runs inside
  // acceptInvitation (advisory lock + count under the lock) via seatLimit.
  let seatLimit: number | undefined;
  const [inv] = await db
    .select({
      orgId: orgInvitations.orgId,
      ownerUserId: organizations.ownerUserId,
    })
    .from(orgInvitations)
    .innerJoin(organizations, eq(organizations.id, orgInvitations.orgId))
    .where(eq(orgInvitations.token, parsed.data.token));
  if (inv) {
    seatLimit = await seatCapForOwner(inv.ownerUserId);
    // Skip the fast-path check for an idempotent re-accept by someone who is
    // already an active member (`active + 1` over-counts their own seat; the
    // atomic gate skips them too).
    const [already] = await db
      .select({ id: orgMembers.id })
      .from(orgMembers)
      .where(
        and(
          eq(orgMembers.orgId, inv.orgId),
          eq(orgMembers.userId, user.id),
          eq(orgMembers.status, 'active'),
        ),
      );
    if (!already) {
      const active = await countActiveMembers(inv.orgId);
      if (active + 1 > seatLimit) return fail('seat_limit_reached');
    }
  }

  try {
    // Exact invitation identity when known (token + org-scoped row from the
    // pre-read). acceptInvitation still re-claims under row lock by token.
    await acceptInvitation(
      { token: parsed.data.token, userId: user.id },
      { seatLimit },
    );
  } catch (err) {
    if (err instanceof InvitationError) return fail(err.code);
    if (err instanceof OrgError) return fail(err.code);
    throw err;
  }

  revalidatePath('/[locale]/app', 'layout');
  return { ok: true };
}

/**
 * Self-service leave for a non-owner member of their ACTIVE org. The owner is
 * blocked in the db layer (owner_cannot_leave). Clears the active-org pointer
 * so the leaver lands back in their personal workspace.
 */
export async function leaveTeamAction(): Promise<ActionResult> {
  const actor = await resolveActorOrFail();
  if (!actor.ok) return fail(actor.error);
  const user = actor.user;
  const org = await getOrgContext(user.id);
  if (!org) return fail('not_a_member');
  const orgId = org.org.id;
  try {
    await offboardOrganizationMember({
      orgId,
      memberUserId: user.id,
      actorUserId: user.id,
      onViewingsCancelled: (cancelled, tx) =>
        notifyViewingsCancelled(tx, cancelled, 'agent'),
    });
  } catch (err) {
    if (err instanceof OrgError) return fail(err.code);
    throw err;
  }
  revalidatePath('/[locale]/app/team', 'page');
  revalidatePath('/[locale]/app', 'layout');
  return { ok: true };
}

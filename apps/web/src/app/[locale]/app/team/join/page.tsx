import { and, eq } from 'drizzle-orm';
import { getTranslations } from 'next-intl/server';
import {
  countActiveMembers,
  db,
  organizations,
  orgInvitations,
  orgMembers,
  users,
  type OrgRole,
} from '@reeltor/db';
import { Link } from '@/i18n/navigation';
import { ensureUserCached as ensureUser } from '@/lib/ensure-user';
import { maxTeamMembers } from '@/lib/team-policy';
import { JoinButton } from './_join-button';
import { APP_EYEBROW } from '@/components/app-chrome';
import { formatLocalDate } from '@/lib/day-range';

export const dynamic = 'force-dynamic';

function roleLabelKey(role: OrgRole): 'roleManager' | 'roleAgent' | 'roleViewer' {
  if (role === 'manager') return 'roleManager';
  if (role === 'viewer') return 'roleViewer';
  return 'roleAgent';
}

function capabilityKey(
  role: OrgRole,
): 'capabilityManager' | 'capabilityAgent' | 'capabilityViewer' {
  if (role === 'manager') return 'capabilityManager';
  if (role === 'viewer') return 'capabilityViewer';
  return 'capabilityAgent';
}

/**
 * Format a public seat amount with a localized billing-interval suffix.
 * Never hardcode /mo or /yr — callers pass team.join.perMonth / perYear.
 */
function formatSeatAmount(
  amount: number,
  interval: 'month' | 'year' | null,
  perMonth: string,
  perYear: string,
): string {
  const suffix = interval === 'year' ? perYear : perMonth;
  return `US$ ${amount}${suffix}`;
}

/**
 * Invite expiry is an absolute instant. The invitee has no agent-profile
 * timezone, so render the UTC calendar day rather than the Node process TZ
 * (CI uses America/Argentina/Buenos_Aires).
 */
function formatExpiryDate(date: Date, locale: string): string {
  const tag =
    locale === 'es-AR' ? 'es-AR' : locale === 'pt-BR' ? 'pt-BR' : 'en-US';
  return formatLocalDate(tag, 'UTC', date, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

/**
 * Explicit invite-acceptance page. A signed-in user who opens an invite link
 * lands here; acceptInviteAction verifies their email matches the invitation
 * before joining. The signed-OUT case is handled upstream: the middleware
 * bounces /app/team/join?token=... to sign-in with a callbackUrl that preserves
 * the token, so the user returns to this page after authenticating.
 *
 * Brand-new users invited by email auto-join on account creation (auth.ts) and
 * then land back here via the preserved callbackUrl with the invite already
 * consumed. That happy path must NOT read as an error: when the visitor is
 * already an active member of the invitation's org, show a success state.
 *
 * INV-02: before acceptance, project organization, inviter (when known),
 * localized role + honest capabilities, expiry, and billed member-seat impact
 * from the central interval-matched Team policy. Never invent a seat price.
 *
 * Pre-accept honesty (authoritative-safe): for a valid pending invite, project
 * active member count against the owner's seat cap / TeamPolicy headroom. When
 * the owner is lapsed, ineligible, or the team is full, show a localized
 * capacity/unavailable message and omit the Accept CTA so we never present a
 * doomed click. Atomic acceptInviteAction remains the final authority — a race
 * after render can still fail with seat_limit_reached.
 * Do not surface exact member counts to invitees.
 */
export default async function JoinPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ token?: string }>;
}) {
  const { locale } = await params;
  const { token } = await searchParams;
  const t = await getTranslations({ locale, namespace: 'team' });
  const user = await ensureUser();

  const invite = token
    ? (
        await db
          .select({
            orgId: orgInvitations.orgId,
            status: orgInvitations.status,
            expiresAt: orgInvitations.expiresAt,
            role: orgInvitations.role,
            orgName: organizations.name,
            ownerUserId: organizations.ownerUserId,
            inviterName: users.name,
          })
          .from(orgInvitations)
          .innerJoin(organizations, eq(organizations.id, orgInvitations.orgId))
          .leftJoin(users, eq(users.id, orgInvitations.invitedByUserId))
          .where(eq(orgInvitations.token, token))
      )[0]
    : undefined;

  // Already on the team (typically a brand-new user whose invite was
  // auto-accepted during sign-up, bounced back here by the auth callbackUrl).
  // Checked before any status/expiry branching: an accepted or even expired
  // invite row must not show an error to someone who is already in.
  const membership = invite
    ? (
        await db
          .select({ role: orgMembers.role })
          .from(orgMembers)
          .where(
            and(
              eq(orgMembers.orgId, invite.orgId),
              eq(orgMembers.userId, user.id),
              eq(orgMembers.status, 'active'),
            ),
          )
      )[0]
    : undefined;

  // Expired invites keep status 'pending' by design (accept flips them lazily),
  // so a pure status check would render an Accept button that can only fail.
  // Check expiresAt here so the visitor gets the expired state up front.
  const expired =
    !!invite &&
    invite.status === 'pending' &&
    !!invite.expiresAt &&
    invite.expiresAt.getTime() < Date.now();
  const valid = !!invite && invite.status === 'pending' && !expired && !!token;

  const seatImpactText: string | null = null;
  let roleLabel = '';
  let capabilityText = '';
  let acceptAs = '';
  let inviterName: string | null = null;
  let expiryLabel: string | null = null;
  let unavailableReason: 'full' | null = null;

  if (valid && invite) {
    const role = (invite.role ?? 'agent') as OrgRole;
    roleLabel = t(`members.${roleLabelKey(role)}`);
    capabilityText = t(`join.${capabilityKey(role)}`);
    acceptAs = t('join.acceptAs', { role: roleLabel });
    inviterName = invite.inviterName?.trim() ? invite.inviterName.trim() : null;
    expiryLabel = invite.expiresAt
      ? formatExpiryDate(invite.expiresAt, locale)
      : null;

    const seatCap = maxTeamMembers();
    const activeCount = await countActiveMembers(invite.orgId);
    if (activeCount + 1 > seatCap) {
      unavailableReason = 'full';
    }
  }

  const canAcceptProjected = valid && unavailableReason == null;
  const unavailableText =
    unavailableReason === 'full' ? t('join.unavailableFull') : null;

  return (
    <section className="mx-auto max-w-md">
      <div className="rounded-[24px] border border-white/[0.06] bg-white/[0.02] p-6 text-center sm:p-8">
        <p className={`${APP_EYEBROW} text-sand-200/70`}>
          {t('title')}
        </p>
        {membership ? (
          <>
            <h1
              data-testid="join-already-member"
              className="mt-3 font-display text-[28px] font-semibold leading-[1.1] tracking-tighter text-neutral-50"
            >
              {t('join.alreadyMemberTitle')}
            </h1>
            <p className="mt-2 text-[14px] text-neutral-400">
              {t('join.alreadyMemberBody', { org: invite!.orgName })}
            </p>
            <div className="mt-6 flex justify-center">
              {/* Managers and viewers have a Team page; agents do not (the
                  team page bounces them), so send agents to the dashboard. */}
              {membership.role === 'agent' ? (
                <Link
                  href="/app"
                  className="inline-flex items-center gap-2 rounded-full bg-sand-200 px-5 py-2.5 text-[14px] font-medium text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.5)] transition active:scale-[0.98] hover:bg-sand-100"
                >
                  {t('join.backToApp')}
                </Link>
              ) : (
                <Link
                  href="/app/team"
                  className="inline-flex items-center gap-2 rounded-full bg-sand-200 px-5 py-2.5 text-[14px] font-medium text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.5)] transition active:scale-[0.98] hover:bg-sand-100"
                >
                  {t('join.goToTeam')}
                </Link>
              )}
            </div>
          </>
        ) : valid ? (
          <>
            <h1
              id="join-heading"
              className="mt-3 font-display text-[28px] font-semibold leading-[1.1] tracking-tighter text-neutral-50"
            >
              {t('join.title', { org: invite!.orgName })}
            </h1>
            <p className="mt-2 text-[14px] text-neutral-400">
              {t('join.subtitle')}
            </p>

            {/* INV-02 disclosure: role, capabilities, inviter, expiry, seat. */}
            <div
              data-testid="join-disclosure"
              role="region"
              aria-labelledby="join-disclosure-heading"
              className="mt-5 rounded-[18px] border border-white/[0.06] bg-white/[0.015] p-4 text-left sm:p-5"
            >
              <p
                id="join-disclosure-heading"
                className={`${APP_EYEBROW} text-neutral-400`}
              >
                {t('join.detailsHeading')}
              </p>
              {/*
                Definition list with short term labels (dt) and distinct values
                (dd). Never put the same full sentence in both — screen readers
                would announce it twice. Role keeps the visible eyebrow heading;
                inviter / expiry / seat / capacity use the same short-term pattern.
              */}
              <dl className="mt-3 space-y-3">
                <div>
                  <dt className={`${APP_EYEBROW} text-neutral-500`}>
                    {t('join.roleHeading')}
                  </dt>
                  <dd
                    data-testid="join-role-label"
                    className="mt-1 text-[14px] font-medium text-neutral-100"
                  >
                    {roleLabel}
                  </dd>
                  <dd
                    data-testid="join-role-capability"
                    className="mt-1 text-[13px] leading-relaxed text-neutral-400"
                  >
                    {capabilityText}
                  </dd>
                </div>
                {inviterName ? (
                  <div>
                    <dt className={`${APP_EYEBROW} text-neutral-500`}>
                      {t('join.invitedByHeading')}
                    </dt>
                    <dd
                      data-testid="join-inviter"
                      className="mt-1 text-[13px] text-neutral-300"
                    >
                      {inviterName}
                    </dd>
                  </div>
                ) : null}
                {expiryLabel ? (
                  <div>
                    <dt className={`${APP_EYEBROW} text-neutral-500`}>
                      {t('join.expiresHeading')}
                    </dt>
                    <dd className="mt-1 text-[13px] text-neutral-300">
                      <time
                        data-testid="join-expires"
                        dateTime={invite!.expiresAt!.toISOString()}
                      >
                        {expiryLabel}
                      </time>
                    </dd>
                  </div>
                ) : null}
                {seatImpactText && canAcceptProjected ? (
                  <div>
                    <dt className={`${APP_EYEBROW} text-neutral-500`}>
                      {t('join.seatHeading')}
                    </dt>
                    <dd
                      data-testid="join-seat-impact"
                      className="mt-1 text-[13px] leading-relaxed text-neutral-300"
                    >
                      {seatImpactText}
                    </dd>
                  </div>
                ) : null}
                {unavailableText ? (
                  <div>
                    <dt className={`${APP_EYEBROW} text-neutral-500`}>
                      {t('join.availabilityHeading')}
                    </dt>
                    <dd
                      data-testid="join-unavailable"
                      data-reason={unavailableReason ?? undefined}
                      className="mt-1 text-[13px] leading-relaxed text-amber-100/90"
                    >
                      {unavailableText}
                    </dd>
                  </div>
                ) : null}
              </dl>
            </div>

            <div className="mt-6 flex justify-center">
              {canAcceptProjected ? (
                <JoinButton
                  token={token!}
                  accept={acceptAs}
                  joining={t('join.joining')}
                  success={t('join.success')}
                  mismatchTitle={t('join.mismatchTitle')}
                  mismatchBody={t('join.mismatchBody')}
                  role={(invite!.role ?? 'agent') as OrgRole}
                  roleLabel={roleLabel}
                  seatImpact={seatImpactText ?? undefined}
                />
              ) : (
                <Link
                  href="/app"
                  className="inline-flex items-center gap-2 rounded-full border border-white/15 px-4 py-2 text-[13.5px] font-medium text-neutral-100 transition hover:border-white/25 hover:bg-white/[0.04]"
                >
                  {t('join.backToApp')}
                </Link>
              )}
            </div>
          </>
        ) : (
          <>
            <h1 className="mt-3 font-display text-[24px] font-semibold leading-[1.1] tracking-tighter text-neutral-100">
              {t('join.invalidTitle')}
            </h1>
            <p
              className="mt-2 text-[14px] text-neutral-400"
              data-testid={expired ? 'join-expired-body' : 'join-invalid-body'}
            >
              {expired ? t('errors.invitation_expired') : t('join.invalidBody')}
            </p>
            <div className="mt-6 flex justify-center">
              <Link
                href="/app"
                className="inline-flex items-center gap-2 rounded-full border border-white/15 px-4 py-2 text-[13.5px] font-medium text-neutral-100 transition hover:border-white/25 hover:bg-white/[0.04]"
              >
                {t('join.backToApp')}
              </Link>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

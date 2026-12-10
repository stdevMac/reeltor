import { getTranslations } from 'next-intl/server';
import {
  getUsageCount,
  listMembershipsForUser,
  utcMonthPeriodKey,
  type OrgRole,
} from '@reeltor/db';
import { getAppOrgContext } from '@/lib/org-context';
import { getTeamOverview, listTeammates } from '@/lib/team';
import { maxTeamMembers } from '@/lib/team-policy';
import { setVisibilityAction } from './_actions';
import { AvailabilityToggle } from './_components/availability-toggle';
import { CompanyProfileForm } from './_components/company-profile-form';
import { CreateTeamForm } from './_components/create-team-form';
import { InviteForm } from './_components/invite-form';
import { LeaveTeamButton } from './_components/leave-team-button';
import { MemberRow } from './_components/member-row';
import { RevokeInviteButton } from './_components/revoke-invite-button';
import { TeamActivitySurfaces } from './_components/team-activity-surfaces';
import { APP_EYEBROW } from '@/components/app-chrome';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'team' });
  return { title: t('title') };
}

function roleLabelKey(role: OrgRole): 'roleManager' | 'roleAgent' | 'roleViewer' {
  if (role === 'manager') return 'roleManager';
  if (role === 'viewer') return 'roleViewer';
  return 'roleAgent';
}

export default async function TeamPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ created?: string }>;
}) {
  const { locale } = await params;
  const sp = await searchParams;
  const justCreated = sp.created === '1';
  const t = await getTranslations({ locale, namespace: 'team' });
  const { user, org } = await getAppOrgContext();

  if (!org) {
    const memberships = await listMembershipsForUser(user.id);
    if (memberships.length > 0) {
      const membership = memberships[0]!;
      return (
        <section className="mx-auto max-w-md">
          <div className="text-center">
            <p className={`${APP_EYEBROW} text-neutral-400`}>{t('title')}</p>
            <h1 className="mt-3 font-display text-[34px] font-semibold leading-[1.05] tracking-tighter text-neutral-50">
              {membership.org.name}
            </h1>
          </div>
          <div className="mt-8 rounded-[24px] border border-white/[0.06] bg-white/[0.015] p-7 md:p-8">
            <p className="text-[13.5px] leading-relaxed text-neutral-300">
              {t('personalModeHint.body', { org: membership.org.name })}
            </p>
          </div>
        </section>
      );
    }

    return (
      <section className="mx-auto max-w-md">
        <div className="text-center">
          <p className={`${APP_EYEBROW} text-neutral-400`}>{t('title')}</p>
          <h1 className="mt-3 font-display text-[34px] font-semibold leading-[1.05] tracking-tighter text-neutral-50">
            {t('create.title')}
          </h1>
          <p className="mt-2 text-[14px] text-neutral-400">
            {t('create.subtitle')}
          </p>
        </div>
        <div className="mt-8 rounded-[24px] border border-white/[0.06] bg-white/[0.015] p-7 md:p-8">
          <CreateTeamForm />
        </div>
      </section>
    );
  }

  if (org.role === 'agent') {
    const kinds = ['video', 'message', 'touchup'] as const;
    const periodKey = utcMonthPeriodKey();
    const usage = Object.fromEntries(
      await Promise.all(
        kinds.map(async (kind) => [
          kind,
          await getUsageCount(
            {
              ownerUserId: org.org.ownerUserId,
              orgId: org.org.id,
              memberUserId: user.id,
            },
            kind,
            periodKey,
          ),
        ]),
      ),
    ) as Record<(typeof kinds)[number], number>;
    const caps = {
      video: org.membership.monthlyVideoCap,
      message: org.membership.monthlyMessageCap,
      touchup: org.membership.monthlyTouchupCap,
    };
    const teammates = await listTeammates(org.org.id, org.org.ownerUserId);
    const fmtCap = (cap: number | null) =>
      cap === null ? t('caps.uncapped') : String(cap);

    return (
      <section className="max-w-4xl">
        <header className="min-w-0">
          <h1 className="break-words font-display text-[34px] font-semibold leading-[1.05] tracking-tighter text-neutral-50">
            {org.org.name}
          </h1>
          <p className="mt-2 break-words text-[14px] text-neutral-400">
            {t('memberView.subtitle')}
          </p>
        </header>

        <div className="mt-12">
          <h2 className={`${APP_EYEBROW} text-neutral-400`}>
            {t('memberView.usageTitle')}
          </h2>
          <p className="mt-1.5 text-[13px] text-neutral-500">
            {t('memberView.usageSubtitle')}
          </p>
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3 md:gap-4">
            {kinds.map((kind) => (
              <div
                key={kind}
                className="rounded-[18px] border border-white/[0.06] bg-white/[0.015] p-5"
              >
                <div className="font-display text-[28px] text-neutral-50">
                  {usage[kind]}
                  <span className="text-[16px] text-neutral-500">
                    {' / '}
                    {fmtCap(caps[kind])}
                  </span>
                </div>
                <div className={`mt-1 ${APP_EYEBROW} text-neutral-400`}>
                  {t(`pool.${kind}`)}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="mt-12">
          <h2 className={`${APP_EYEBROW} text-neutral-400`}>
            {t('teammates.title')}
          </h2>
          <p className="mt-1.5 text-[13px] text-neutral-500">
            {t('teammates.subtitle')}
          </p>
          <ul className="mt-4 divide-y divide-white/[0.06] rounded-[18px] border border-white/[0.06] bg-white/[0.015]">
            {teammates.map((tm) => (
              <li
                key={tm.userId}
                className="flex items-center gap-3 px-5 py-3.5"
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-sand-300/10 font-mono text-[13px] text-sand-200">
                  {tm.name.slice(0, 1).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1 break-words text-[13.5px] text-neutral-200">
                  {tm.name}
                  {tm.userId === user.id && (
                    <span className="ml-2 text-[12px] text-neutral-500">
                      {t('teammates.you')}
                    </span>
                  )}
                </span>
                <span className={`shrink-0 ${APP_EYEBROW} text-neutral-400`}>
                  {tm.isOwner
                    ? t('members.owner')
                    : t(`members.${roleLabelKey(tm.role)}`)}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div className="mt-12">
          <h2 className={`${APP_EYEBROW} text-neutral-400`}>
            {t('availability.title')}
          </h2>
          <p className="mt-1.5 text-[13px] text-neutral-500">
            {t('availability.subtitle')}
          </p>
          <div className="mt-4">
            <AvailabilityToggle
              userId={user.id}
              acceptingLeads={org.membership.acceptingLeads}
              labels={{
                accepting: t('availability.accepting'),
                paused: t('availability.paused'),
                turnOn: t('availability.turnOn'),
                turnOff: t('availability.turnOff'),
              }}
            />
          </div>
        </div>

        <div className="mt-14 border-t border-white/[0.05] pt-6">
          <LeaveTeamButton />
        </div>
      </section>
    );
  }

  const isManager = org.role === 'manager';
  const overview = await getTeamOverview(org.org.id, org.org.ownerUserId, user.id);
  const seatCap = maxTeamMembers();
  const isOwner = user.id === org.org.ownerUserId;
  const canManageManagers = isOwner;
  const overSeatCap = overview.seats > seatCap;
  const emphasizeInvite =
    isManager &&
    (justCreated ||
      (overview.members.length <= 1 && overview.pendingInvites.length === 0));

  const reassignTargets = overview.members.map((m) => ({
    userId: m.userId,
    name: m.name,
  }));

  return (
    <section className="max-w-4xl">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="break-words font-display text-[34px] font-semibold leading-[1.05] tracking-tighter text-neutral-50">
            {org.org.name}
          </h1>
          <p className="mt-2 break-words text-[14px] text-neutral-400">
            {t('subtitle')}
          </p>
        </div>
        <span className={`${APP_EYEBROW} text-neutral-400`}>
          {t('seats.label')}:{' '}
          {t('seats.value', { active: overview.seats, total: seatCap })}
        </span>
      </header>

      {emphasizeInvite && (
        <div
          id="team-invite"
          data-testid="team-invite-first"
          className="mt-8 rounded-[24px] border border-sand-300/30 bg-sand-300/[0.08] p-7 md:p-8"
        >
          <p className={`${APP_EYEBROW} text-sand-200`}>
            {t('inviteFirst.eyebrow')}
          </p>
          <h2 className="mt-2 font-display text-[22px] font-semibold tracking-tight text-neutral-50">
            {t('inviteFirst.title')}
          </h2>
          <p className="mt-1.5 text-[13.5px] leading-relaxed text-neutral-400">
            {t('inviteFirst.body')}
          </p>
          <div className="mt-5">
            <InviteForm
              locale={locale}
              canManageManagers={canManageManagers}
              seatBillingOn={false}
              seatPriceUsd={null}
              interval={null}
            />
          </div>
        </div>
      )}

      {isOwner && (
        <div className="mt-10 rounded-[24px] border border-white/[0.06] bg-white/[0.015] p-7 md:p-8">
          <h2 className="font-display text-[20px] font-semibold tracking-tight text-neutral-50">
            {t('companyProfile.title')}
          </h2>
          <div className="mt-5 max-w-md">
            <CompanyProfileForm
              initialName={org.org.name}
              initialBrandName={org.org.brandName ?? ''}
            />
          </div>
        </div>
      )}

      {isOwner && (
        <div className="mt-10 rounded-[24px] border border-white/[0.06] bg-white/[0.015] p-7 md:p-8">
          <h2 className="font-display text-[20px] font-semibold tracking-tight text-neutral-50">
            {t('visibility.title')}
          </h2>
          <p className="mt-1.5 text-[13px] text-neutral-500">
            {t('visibility.subtitle')}
          </p>
          <form
            action={async (formData) => {
              await setVisibilityAction(formData);
            }}
            className="mt-5 flex max-w-lg flex-col gap-4"
            data-testid="visibility-toggles"
          >
            <label className="flex flex-col gap-1">
              <span className={`${APP_EYEBROW} text-neutral-400`}>
                {t('visibility.leadsLabel')}
              </span>
              <select
                name="leadVisibility"
                defaultValue={org.org.leadVisibility ?? 'org'}
                className="rounded-lg border border-white/[0.08] bg-white/[0.02] px-3 py-2 text-[13px] text-neutral-100"
              >
                <option value="org">{t('visibility.orgWide')}</option>
                <option value="assigned">{t('visibility.assignedOnly')}</option>
              </select>
              <span className="text-[12px] text-neutral-500">
                {t('visibility.leadsHint')}
              </span>
            </label>
            <label className="flex flex-col gap-1">
              <span className={`${APP_EYEBROW} text-neutral-400`}>
                {t('visibility.clientsLabel')}
              </span>
              <select
                name="clientVisibility"
                defaultValue={org.org.clientVisibility ?? 'org'}
                className="rounded-lg border border-white/[0.08] bg-white/[0.02] px-3 py-2 text-[13px] text-neutral-100"
              >
                <option value="org">{t('visibility.orgWide')}</option>
                <option value="assigned">{t('visibility.assignedOnly')}</option>
              </select>
              <span className="text-[12px] text-neutral-500">
                {t('visibility.clientsHint')}
              </span>
            </label>
            <button
              type="submit"
              className="self-start rounded-full bg-sand-200 px-4 py-1.5 text-[12.5px] font-medium text-neutral-950 transition hover:bg-sand-100"
            >
              {t('visibility.save')}
            </button>
          </form>
        </div>
      )}

      {overSeatCap && isManager && (
        <div
          role="status"
          data-testid="team-over-cap-notice"
          className="mt-8 rounded-[20px] border border-amber-300/25 bg-amber-400/[0.06] p-5"
        >
          <p className={`${APP_EYEBROW} text-amber-200`}>
            {t('seats.overCapTitle')}
          </p>
          <p className="mt-1.5 text-[13.5px] leading-relaxed text-neutral-300">
            {t('seats.overCapBody', { active: overview.seats, total: seatCap })}
          </p>
        </div>
      )}

      <div className="mt-12">
        <h2 className={`${APP_EYEBROW} text-neutral-400`}>
          {t('members.title')}
        </h2>
        {overview.members.length === 0 ? (
          <p className="mt-4 text-[14px] text-neutral-500">
            {t('members.empty')}
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-white/[0.05] border-y border-white/[0.05]">
            {overview.members.map((m) =>
              isManager ? (
                <MemberRow
                  key={m.userId}
                  member={m}
                  isSelf={m.userId === user.id}
                  reassignTargets={reassignTargets.filter(
                    (r) => r.userId !== m.userId,
                  )}
                  canManageManagers={canManageManagers}
                />
              ) : (
                <ReadOnlyMemberRow
                  key={m.userId}
                  name={m.name}
                  email={m.email}
                  isOwner={m.isOwner}
                  isSelf={m.userId === user.id}
                  roleLabel={t(`members.${roleLabelKey(m.role)}`)}
                  youLabel={t('members.you')}
                  ownerLabel={t('members.owner')}
                  caps={m.caps}
                  uncappedLabel={t('caps.uncapped')}
                  capsLabel={t('members.capsLabel')}
                />
              ),
            )}
          </ul>
        )}
      </div>

      {isManager && overview.members.length > 0 && (
        <div className="mt-12">
          <h2 className={`${APP_EYEBROW} text-neutral-400`}>
            {t('activity.title')}
          </h2>
          <p className="mt-1.5 text-[13px] text-neutral-500">
            {t('activity.subtitle')}
          </p>
          <TeamActivitySurfaces
            rows={overview.activityAssignees ?? overview.members}
            labels={{
              listings: t('activity.listings'),
              leads: t('activity.leads'),
              videos: t('activity.videos'),
              agent: t('activity.agent'),
              former: t('activity.former'),
            }}
          />
        </div>
      )}

      {isManager ? (
        emphasizeInvite ? (
          <div className="mt-10 rounded-[24px] border border-white/[0.06] bg-white/[0.015] p-7 md:p-8">
            <h2 className="font-display text-[20px] font-semibold tracking-tight text-neutral-50">
              {t('pending.title')}
            </h2>
            {overview.pendingInvites.length === 0 ? (
              <p className="mt-4 text-[14px] text-neutral-500">
                {t('pending.empty')}
              </p>
            ) : (
              <ul className="mt-4 divide-y divide-white/[0.05] border-y border-white/[0.05]">
                {overview.pendingInvites.map((inv) => (
                  <li
                    key={inv.id}
                    className="flex flex-wrap items-center justify-between gap-3 py-3"
                  >
                    <div className="min-w-0">
                      <p className="break-all text-[14px] text-neutral-100">
                        {inv.email}
                      </p>
                      <p className="mt-0.5 flex items-center gap-2">
                        <span className="inline-flex items-center rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.16em] text-neutral-300">
                          {t(`members.${roleLabelKey(inv.role)}`)}
                        </span>
                        <span className={`${APP_EYEBROW} text-neutral-500`}>
                          {t('pending.status')}
                        </span>
                      </p>
                    </div>
                    <RevokeInviteButton
                      inviteId={inv.id}
                      label={t('pending.revoke')}
                    />
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <div className="mt-10 grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="rounded-[24px] border border-white/[0.06] bg-white/[0.015] p-7 md:p-8">
              <h2 className="font-display text-[20px] font-semibold tracking-tight text-neutral-50">
                {t('invite.title')}
              </h2>
              <p className="mt-1.5 text-[13px] text-neutral-400">
                {t('invite.subtitle')}
              </p>
              <div className="mt-5">
                <InviteForm
                  locale={locale}
                  canManageManagers={canManageManagers}
                  seatBillingOn={false}
                  seatPriceUsd={null}
                  interval={null}
                />
              </div>
            </div>

            <div className="rounded-[24px] border border-white/[0.06] bg-white/[0.015] p-7 md:p-8">
              <h2 className="font-display text-[20px] font-semibold tracking-tight text-neutral-50">
                {t('pending.title')}
              </h2>
              {overview.pendingInvites.length === 0 ? (
                <p className="mt-4 text-[14px] text-neutral-500">
                  {t('pending.empty')}
                </p>
              ) : (
                <ul className="mt-4 divide-y divide-white/[0.05] border-y border-white/[0.05]">
                  {overview.pendingInvites.map((inv) => (
                    <li
                      key={inv.id}
                      className="flex flex-wrap items-center justify-between gap-3 py-3"
                    >
                      <div className="min-w-0">
                        <p className="break-all text-[14px] text-neutral-100">
                          {inv.email}
                        </p>
                        <p className="mt-0.5 flex items-center gap-2">
                          <span className="inline-flex items-center rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.16em] text-neutral-300">
                            {t(`members.${roleLabelKey(inv.role)}`)}
                          </span>
                          <span className={`${APP_EYEBROW} text-neutral-500`}>
                            {t('pending.status')}
                          </span>
                        </p>
                      </div>
                      <RevokeInviteButton
                        inviteId={inv.id}
                        label={t('pending.revoke')}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )
      ) : (
        <div className="mt-10 rounded-[24px] border border-white/[0.06] bg-white/[0.015] p-7 md:p-8">
          <h2 className="font-display text-[20px] font-semibold tracking-tight text-neutral-50">
            {t('pending.title')}
          </h2>
          {overview.pendingInvites.length === 0 ? (
            <p className="mt-4 text-[14px] text-neutral-500">
              {t('pending.empty')}
            </p>
          ) : (
            <ul className="mt-4 divide-y divide-white/[0.05] border-y border-white/[0.05]">
              {overview.pendingInvites.map((inv) => (
                <li
                  key={inv.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <p className="break-all text-[14px] text-neutral-100">
                    {inv.email}
                  </p>
                  <span className="inline-flex items-center rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.16em] text-neutral-300">
                    {t(`members.${roleLabelKey(inv.role)}`)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {user.id !== org.org.ownerUserId && (
        <div className="mt-14 border-t border-white/[0.05] pt-6">
          <LeaveTeamButton />
        </div>
      )}
    </section>
  );
}

function ReadOnlyMemberRow({
  name,
  email,
  isOwner,
  isSelf,
  roleLabel,
  youLabel,
  ownerLabel,
  caps,
  uncappedLabel,
  capsLabel,
}: {
  name: string;
  email: string;
  isOwner: boolean;
  isSelf: boolean;
  roleLabel: string;
  youLabel: string;
  ownerLabel: string;
  caps: { video: number | null; message: number | null; touchup: number | null };
  uncappedLabel: string;
  capsLabel: string;
}) {
  const fmt = (n: number | null) => (n === null ? uncappedLabel : String(n));
  return (
    <li className="flex flex-col gap-3 py-4 md:flex-row md:items-center md:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="break-words text-[15px] font-medium text-neutral-100">
            {name}
          </span>
          {isOwner && (
            <span className="inline-flex items-center rounded-full border border-sand-300/40 bg-sand-300/[0.08] px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.16em] text-sand-100">
              {ownerLabel}
            </span>
          )}
          {isSelf && (
            <span className="inline-flex items-center rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.16em] text-neutral-300">
              {youLabel}
            </span>
          )}
        </div>
        <p className="mt-0.5 break-all text-[13px] text-neutral-500">{email}</p>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
        <span className="inline-flex items-center rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.16em] text-neutral-300">
          {roleLabel}
        </span>
        <span className="break-words font-mono text-[11px] text-neutral-500">
          {capsLabel}: {fmt(caps.video)} / {fmt(caps.message)} / {fmt(caps.touchup)}
        </span>
      </div>
    </li>
  );
}

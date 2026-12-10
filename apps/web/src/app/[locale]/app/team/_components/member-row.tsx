'use client';

import { useId, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import type { OrgRole } from '@reeltor/db';
import { useRouter } from '@/i18n/navigation';
import { useToast } from '@/components/toast';
import { changeRoleAction, setCapsAction } from '../_actions';
import { teamErrorMessage } from '../_error-message';
import { AvailabilityToggle } from './availability-toggle';
import { RemoveMemberDialog, type ReassignTarget } from './remove-member-dialog';
import {
  CAP_PRESETS,
  PRESET_ORDER,
  presetForCaps,
  type PresetKey,
} from './cap-presets';
import {
  changeRoleOptions,
  showAgentToViewerImpact,
  type AssignableRole,
} from './role-eligibility';
import { APP_EYEBROW } from '@/components/app-chrome';

export interface MemberRowData {
  userId: string;
  name: string;
  email: string;
  role: OrgRole;
  isOwner: boolean;
  acceptingLeads: boolean;
  caps: { video: number | null; message: number | null; touchup: number | null };
  usage: { video: number; message: number; touchup: number };
}

/**
 * Empty input maps to null (uncapped); a valid non-negative number parses to
 * its floor. Anything else (garbage paste, negative, NaN) is REJECTED with
 * undefined so the save is blocked, instead of silently uncapping the member.
 */
export function toCap(value: string): number | null | undefined {
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
}

function capInput(cap: number | null): string {
  return cap === null ? '' : String(cap);
}

/**
 * One interactive roster row (manager view). The manager can change the
 * member's role and per-agent monthly caps, and remove them. The owner row
 * locks the role select and hides Remove; a manager also cannot remove their
 * own row.
 *
 * `canManageManagers` is owner-only: non-owners never see a Manager promotion
 * option. An existing Manager value is preserved for display so the select
 * stays truthful without offering forbidden promotions.
 */
export function MemberRow({
  member,
  isSelf,
  reassignTargets,
  canManageManagers,
}: {
  member: MemberRowData;
  isSelf: boolean;
  reassignTargets: ReassignTarget[];
  /** True only for the organization owner (promote to Manager). */
  canManageManagers: boolean;
}) {
  const t = useTranslations('team');
  const router = useRouter();
  const toast = useToast();
  const roleHelpId = useId();
  const impactId = useId();
  const [rolePending, startRoleTransition] = useTransition();
  const [capsPending, startCapsTransition] = useTransition();

  const [video, setVideo] = useState(capInput(member.caps.video));
  const [message, setMessage] = useState(capInput(member.caps.message));
  const [touchup, setTouchup] = useState(capInput(member.caps.touchup));
  // Local preview for help/impact text while a role change is in flight; the
  // select's committed value remains member.role until refresh after success.
  const [previewRole, setPreviewRole] = useState<OrgRole>(member.role);
  // Polite live region for completed role changes (design §9). Cleared on the
  // next attempt so re-announcements work when the same role is re-selected
  // after a later edit.
  const [roleStatus, setRoleStatus] = useState('');

  const roleOptions = changeRoleOptions(canManageManagers, member.role);
  const displayRole: OrgRole = roleOptions.includes(previewRole as AssignableRole)
    ? previewRole
    : member.role;
  const helpRole: AssignableRole =
    displayRole === 'manager' || displayRole === 'viewer' || displayRole === 'agent'
      ? displayRole
      : 'agent';
  const impactVisible = showAgentToViewerImpact(member.role, helpRole);
  const describedBy = impactVisible
    ? `${roleHelpId} ${impactId}`
    : roleHelpId;

  function roleLabel(r: AssignableRole): string {
    if (r === 'manager') return t('members.roleManager');
    if (r === 'viewer') return t('members.roleViewer');
    return t('members.roleAgent');
  }

  function roleHelp(r: AssignableRole): string {
    if (r === 'manager') return t('roles.helpManager');
    if (r === 'viewer') return t('roles.helpViewer');
    return t('roles.helpAgent');
  }

  function changeRole(role: OrgRole) {
    setPreviewRole(role);
    setRoleStatus('');
    startRoleTransition(async () => {
      let res;
      try {
        res = await changeRoleAction({ userId: member.userId, role });
      } catch {
        // A rejected server-action promise has no typed ActionResult. Restore
        // the authoritative prop and surface one safe error instead of leaving
        // the optimistic selector on a role that was never persisted.
        setPreviewRole(member.role);
        toast.error(teamErrorMessage(undefined, t));
        return;
      }
      if (res.ok) {
        setRoleStatus(t('roles.roleChanged'));
        router.refresh();
      } else {
        // Revert preview so help text matches the still-persisted role.
        setPreviewRole(member.role);
        toast.error(teamErrorMessage(res.error, t));
      }
    });
  }

  function saveCaps() {
    const videoCap = toCap(video);
    const messageCap = toCap(message);
    const touchupCap = toCap(touchup);
    // Reject unparseable input up front: submitting it as "no cap" would
    // silently uncap the member (garbage paste must never widen a limit).
    if (
      videoCap === undefined ||
      messageCap === undefined ||
      touchupCap === undefined
    ) {
      toast.error(t('errors.invalid_input'));
      return;
    }
    startCapsTransition(async () => {
      const res = await setCapsAction({
        userId: member.userId,
        video: videoCap,
        message: messageCap,
        touchup: touchupCap,
      });
      if (res.ok) {
        router.refresh();
      } else {
        toast.error(teamErrorMessage(res.error, t));
      }
    });
  }

  /**
   * Fill the three cap inputs from a named preset. Pure UI: the manager still
   * presses Save to persist. 'custom' is a no-op (it only ever appears as the
   * reflected value when the live inputs match no preset).
   */
  function applyPreset(key: PresetKey) {
    if (key === 'custom') return;
    const preset = CAP_PRESETS[key];
    setVideo(capInput(preset.video));
    setMessage(capInput(preset.message));
    setTouchup(capInput(preset.touchup));
  }

  // Reflect the current inputs so the select shows 'custom' when the live
  // values match no preset. Unparseable input (toCap → undefined) coerces to
  // null here purely for matching; the real save still rejects it.
  const currentPreset = presetForCaps({
    video: toCap(video) ?? null,
    message: toCap(message) ?? null,
    touchup: toCap(touchup) ?? null,
  });

  // RESP-01: ≥44px touch targets on phone; denser padding at sm+ so desktop
  // roster rows stay compact. Height is enforced via min-h, not only py.
  const capInputCls =
    'w-full min-h-[44px] rounded-lg border border-white/[0.08] bg-white/[0.02] px-2.5 py-2.5 text-[13px] text-neutral-100 outline-none transition placeholder:text-neutral-500 focus:border-sand-300/40 focus:ring-2 focus:ring-sand-300/30 disabled:opacity-50 sm:min-h-0 sm:py-1.5';

  return (
    <li className="flex flex-col gap-4 py-5 lg:flex-row lg:items-start lg:justify-between">
      {/* Identity — wrap long names/emails so 320px never forces horizontal scroll. */}
      <div className="min-w-0 lg:pt-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="break-words text-[15px] font-medium text-neutral-100">
            {member.name}
          </span>
          {member.isOwner && (
            <span className="inline-flex items-center rounded-full border border-sand-300/40 bg-sand-300/[0.08] px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.16em] text-sand-100">
              {t('members.owner')}
            </span>
          )}
          {isSelf && (
            <span className="inline-flex items-center rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.16em] text-neutral-300">
              {t('members.you')}
            </span>
          )}
        </div>
        <p className="mt-0.5 break-all text-[13px] text-neutral-500">
          {member.email}
        </p>
        {/* Month-to-date usage of each capped kind (matches the enforced cap). */}
        <p className="mt-1.5 font-mono text-[11px] tabular-nums text-neutral-500">
          {t('caps.video')}: {member.usage.video}
          {member.caps.video !== null ? ` / ${member.caps.video}` : ''} ·{' '}
          {t('caps.message')}: {member.usage.message}
          {member.caps.message !== null ? ` / ${member.caps.message}` : ''} ·{' '}
          {t('caps.touchup')}: {member.usage.touchup}
          {member.caps.touchup !== null ? ` / ${member.caps.touchup}` : ''}
        </p>
        {member.role !== 'viewer' && (
          <div className="mt-2">
            <AvailabilityToggle
              userId={member.userId}
              acceptingLeads={member.acceptingLeads}
              labels={{
                accepting: t('availability.accepting'),
                paused: t('availability.paused'),
                turnOn: t('availability.turnOn'),
                turnOff: t('availability.turnOff'),
              }}
            />
          </div>
        )}
      </div>

      {/* Controls — stack on narrow; role/preset full-width; caps are a grid. */}
      <div className="flex w-full min-w-0 flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-end lg:w-auto lg:justify-end">
        {/* Role */}
        <div className="block w-full min-w-0 sm:max-w-[260px]">
          <label className="block" htmlFor={`${roleHelpId}-select`}>
            <span className={`block ${APP_EYEBROW} text-neutral-400`}>
              {t('members.roleLabel')}
            </span>
          </label>
          <select
            id={`${roleHelpId}-select`}
            value={displayRole}
            disabled={member.isOwner || rolePending}
            onChange={(e) => changeRole(e.target.value as OrgRole)}
            aria-describedby={describedBy}
            className="mt-1 w-full cursor-pointer rounded-lg border border-white/[0.08] bg-white/[0.02] px-3 py-1.5 text-[13px] text-neutral-100 outline-none transition focus:border-sand-300/40 focus:ring-2 focus:ring-sand-300/30 disabled:cursor-not-allowed disabled:opacity-50 sm:w-[140px]"
          >
            {roleOptions.map((r) => (
              <option key={r} value={r}>
                {roleLabel(r)}
              </option>
            ))}
          </select>
          <p
            id={roleHelpId}
            className="mt-1.5 text-[11.5px] leading-relaxed text-neutral-500"
          >
            {member.isOwner ? t('roles.helpOwner') : roleHelp(helpRole)}
          </p>
          {impactVisible && (
            <p
              id={impactId}
              className="mt-1 text-[11.5px] leading-relaxed text-amber-200/90"
            >
              {t('roles.agentToViewerImpact')}
            </p>
          )}
          {!canManageManagers && !member.isOwner && member.role !== 'manager' && (
            <p className="mt-1 text-[11.5px] leading-relaxed text-neutral-500">
              {t('roles.ownerOnlyManagers')}
            </p>
          )}
          <span role="status" aria-live="polite" className="sr-only">
            {roleStatus}
          </span>
        </div>

        {/* Caps */}
        <div className="w-full min-w-0 sm:w-auto">
          <span className={`block ${APP_EYEBROW} text-neutral-400`}>
            {t('members.capsLabel')}
          </span>
          {/* Preset shortcut — owner is never cappable, so it is hidden there. */}
          {!member.isOwner && (
            <label className="mt-1 block w-full sm:w-[240px]">
              <span className="sr-only">{t('members.presets.label')}</span>
              <select
                value={currentPreset}
                disabled={capsPending}
                onChange={(e) => applyPreset(e.target.value as PresetKey)}
                aria-label={t('members.presets.label')}
                className="w-full cursor-pointer rounded-lg border border-white/[0.08] bg-white/[0.02] px-3 py-1.5 text-[13px] text-neutral-100 outline-none transition focus:border-sand-300/40 focus:ring-2 focus:ring-sand-300/30 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {PRESET_ORDER.map((key) => (
                  <option key={key} value={key}>
                    {t(`members.presets.${key}`)}
                  </option>
                ))}
                <option value="custom">{t('members.presets.custom')}</option>
              </select>
            </label>
          )}
          {/* RESP-01: 2-col grid on phones, 4-col at sm+ (3 caps + Save).
              Save is full-width (col-span-2) below sm so it never clips.
              es-AR/pt cap names stay readable in the 2-col phone grid. */}
          <div
            data-testid="team-cap-controls"
            className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-4 sm:items-end"
          >
            <label className="block min-w-0">
              <span className={`mb-1 block break-words ${APP_EYEBROW} text-neutral-500`}>
                {t('caps.video')}
              </span>
              <input
                type="number"
                min={0}
                inputMode="numeric"
                value={video}
                onChange={(e) => setVideo(e.target.value)}
                placeholder={t('caps.placeholder')}
                aria-label={t('caps.video')}
                disabled={capsPending}
                className={capInputCls}
              />
            </label>
            <label className="block min-w-0">
              <span className={`mb-1 block break-words ${APP_EYEBROW} text-neutral-500`}>
                {t('caps.message')}
              </span>
              <input
                type="number"
                min={0}
                inputMode="numeric"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder={t('caps.placeholder')}
                aria-label={t('caps.message')}
                disabled={capsPending}
                className={capInputCls}
              />
            </label>
            <label className="block min-w-0">
              <span className={`mb-1 block break-words ${APP_EYEBROW} text-neutral-500`}>
                {t('caps.touchup')}
              </span>
              <input
                type="number"
                min={0}
                inputMode="numeric"
                value={touchup}
                onChange={(e) => setTouchup(e.target.value)}
                placeholder={t('caps.placeholder')}
                aria-label={t('caps.touchup')}
                disabled={capsPending}
                className={capInputCls}
              />
            </label>
            <button
              type="button"
              onClick={saveCaps}
              disabled={capsPending}
              data-testid="team-cap-save"
              className="col-span-2 w-full min-h-[44px] self-end rounded-full border border-white/10 bg-white/[0.02] px-4 py-2.5 font-mono text-[11px] uppercase tracking-[0.16em] text-neutral-200 transition hover:border-white/20 disabled:opacity-50 sm:col-span-1 sm:min-h-0 sm:py-1.5"
            >
              {capsPending ? t('members.saving') : t('members.save')}
            </button>
          </div>
        </div>

        {/* Remove — hidden for the owner and for the manager's own row. */}
        {!member.isOwner && !isSelf && (
          <RemoveMemberDialog
            userId={member.userId}
            name={member.name}
            reassignTargets={reassignTargets}
            triggerLabel={t('members.remove')}
          />
        )}
      </div>
    </li>
  );
}

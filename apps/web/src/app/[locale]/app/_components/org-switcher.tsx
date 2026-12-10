'use client';

import { useTransition } from 'react';
import { useRouter } from '@/i18n/navigation';
import { useToast } from '@/components/toast';
import { switchActiveOrgAction } from '../team/_actions';

export interface OrgSwitcherOption {
  id: string;
  name: string;
}

/**
 * Compact active-workspace selector for the sidebar. Lets a member who belongs
 * to one or more brokerages flip between Personal mode and each team. The
 * parent hides this entirely for solo users with no memberships (nothing to
 * switch to). Owners are pinned to their own team: the parent renders them with
 * showPersonal=false and a single option, so the control reads as fixed context
 * rather than a chooser.
 */
export function OrgSwitcher({
  current,
  options,
  showPersonal,
  personalLabel,
  ariaLabel,
  errorLabel,
}: {
  /** The active org id, or null when in Personal mode. */
  current: string | null;
  options: OrgSwitcherOption[];
  /** Whether to offer the Personal option (false for owners, pinned to team). */
  showPersonal: boolean;
  personalLabel: string;
  ariaLabel: string;
  errorLabel: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();

  return (
    <label className="block">
      <span className="sr-only">{ariaLabel}</span>
      <select
        aria-label={ariaLabel}
        disabled={pending}
        value={current ?? '__personal__'}
        onChange={(e) => {
          const value = e.target.value;
          const orgId = value === '__personal__' ? null : value;
          startTransition(async () => {
            const res = await switchActiveOrgAction({ orgId });
            if (res.ok) {
              router.refresh();
            } else {
              toast.error(errorLabel);
            }
          });
        }}
        className="w-full max-w-full cursor-pointer truncate rounded-lg border border-white/[0.08] bg-white/[0.02] px-2 py-2 text-[12px] font-medium text-neutral-200 outline-none transition hover:border-white/20 focus:border-sand-300/40 focus:ring-2 focus:ring-sand-300/30 disabled:opacity-50 lg:px-3 lg:text-[12.5px] lg:group-data-[collapsed=true]/sidebar:px-1 lg:group-data-[collapsed=true]/sidebar:text-[9px]"
      >
        {showPersonal && (
          <option value="__personal__">{personalLabel}</option>
        )}
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    </label>
  );
}

'use client';

import { useId, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from '@/i18n/navigation';
import { useToast } from '@/components/toast';
import { inviteMemberAction } from '../_actions';
import { teamErrorMessage } from '../_error-message';
import {
  inviteRoleOptions,
  type AssignableRole,
} from './role-eligibility';
import { APP_EYEBROW } from '@/components/app-chrome';

/**
 * Manager-only invite control. Creating an invite returns a token; we build the
 * shareable join link client-side and surface it with a copy button so the
 * manager can hand it off even before the invitee signs in.
 */
export function InviteForm({
  locale,
  canManageManagers,
  seatBillingOn = false,
  seatPriceUsd = null,
  interval = 'month',
}: {
  locale: string;
  canManageManagers: boolean;
  /** True when seat billing is enabled for the owner's TeamPolicy interval.
   *  When on, the "accepting adds a billed seat" warning always shows: with a
   *  price it names the amount on the owner's cadence (month vs year), without
   *  one it falls back to a no-amount variant so the manager is never left
   *  unwarned. */
  seatBillingOn?: boolean;
  /** Display-only per-seat USD amount, or null when unset. */
  seatPriceUsd?: number | null;
  /** Owner billing interval — drives month vs year seat-note copy. */
  interval?: 'month' | 'year' | null;
}) {
  const t = useTranslations('team');
  const router = useRouter();
  const toast = useToast();
  const roleHelpId = useId();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<AssignableRole>('agent');
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, startTransition] = useTransition();
  const roleOptions = inviteRoleOptions(canManageManagers);
  const selectedRole: AssignableRole = roleOptions.includes(role) ? role : 'agent';

  function roleLabel(value: AssignableRole): string {
    if (value === 'manager') return t('members.roleManager');
    if (value === 'viewer') return t('members.roleViewer');
    return t('members.roleAgent');
  }

  function roleHelp(value: AssignableRole): string {
    if (value === 'manager') return t('roles.helpManager');
    if (value === 'viewer') return t('roles.helpViewer');
    return t('roles.helpAgent');
  }

  function submit() {
    const trimmed = email.trim();
    if (!trimmed) {
      toast.error(t('errors.invalid_input'));
      return;
    }
    startTransition(async () => {
      const res = await inviteMemberAction({ email: trimmed, role: selectedRole });
      if (res.ok && res.inviteToken) {
        // Absolute URL: the link is copied into WhatsApp/email, where a bare
        // path is useless. window is always available in this click handler.
        setLink(
          `${window.location.origin}/${locale}/app/team/join?token=${res.inviteToken}`,
        );
        setCopied(false);
        setEmail('');
        // Only claim "we emailed a join link" when the server actually sent it
        // (Resend configured AND the send succeeded). When it did not go out
        // (Resend unconfigured or the send failed), the copy-link below is the
        // only working path, so toast the clipboard-only variant instead of
        // lying about a delivered email.
        toast.success(t(res.emailSent ? 'invite.sentEmailed' : 'invite.sent'));
        router.refresh();
      } else {
        toast.error(teamErrorMessage(res.error, t));
      }
    });
  }

  async function copyLink() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard blocked (insecure context / denied). Leave the link visible
      // so the manager can select and copy it manually.
    }
  }

  const seatNoteKey =
    interval === 'year' ? 'invite.seatNoteYear' : 'invite.seatNoteMonth';

  return (
    <div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="space-y-4"
      >
        <label className="block">
          <span className={`block ${APP_EYEBROW} text-neutral-400`}>
            {t('invite.emailLabel')}
          </span>
          <input
            type="email"
            name="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder={t('invite.emailPlaceholder')}
            autoComplete="off"
            required
            disabled={pending}
            className="mt-1.5 w-full rounded-lg border border-white/[0.08] bg-white/[0.02] px-3 py-2 text-[14px] text-neutral-100 outline-none transition placeholder:text-neutral-500 focus:border-sand-300/40 focus:ring-2 focus:ring-sand-300/30 disabled:opacity-50"
          />
        </label>

        <div className="block">
          <label className="block" htmlFor={`${roleHelpId}-select`}>
            <span className={`block ${APP_EYEBROW} text-neutral-400`}>
              {t('invite.roleLabel')}
            </span>
          </label>
          <select
            id={`${roleHelpId}-select`}
            name="role"
            value={selectedRole}
            onChange={(e) => setRole(e.target.value as AssignableRole)}
            disabled={pending}
            aria-describedby={roleHelpId}
            className="mt-1.5 w-full cursor-pointer rounded-lg border border-white/[0.08] bg-white/[0.02] px-3 py-2 text-[14px] text-neutral-100 outline-none transition focus:border-sand-300/40 focus:ring-2 focus:ring-sand-300/30 disabled:opacity-50"
          >
            {roleOptions.map((value) => (
              <option key={value} value={value}>
                {roleLabel(value)}
              </option>
            ))}
          </select>
          <p id={roleHelpId} className="mt-2 text-[12.5px] leading-relaxed text-neutral-500">
            {roleHelp(selectedRole)}
          </p>
          {!canManageManagers && (
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-neutral-500">
              {t('roles.ownerOnlyManagers')}
            </p>
          )}
        </div>

        <button
          type="submit"
          disabled={pending}
          className="inline-flex items-center gap-2 rounded-full bg-sand-200 px-5 py-2.5 text-[14px] font-medium text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.5)] transition active:scale-[0.98] hover:bg-sand-100 disabled:opacity-50"
        >
          {pending ? t('invite.sending') : t('invite.cta')}
        </button>
      </form>

      {seatBillingOn && (
        <p className="mt-3 text-[12.5px] text-neutral-500" data-testid="invite-seat-note">
          {seatPriceUsd != null
            ? t(seatNoteKey, { amount: `US$ ${seatPriceUsd}` })
            : t('invite.seatNoteNoAmount')}
        </p>
      )}

      {link && (
        <div className="mt-5 rounded-[18px] border border-white/[0.06] bg-white/[0.015] p-4">
          <div className={`${APP_EYEBROW} text-neutral-400`}>
            {t('invite.linkLabel')}
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <code className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-neutral-300">
              {link}
            </code>
            <button
              type="button"
              onClick={() => void copyLink()}
              className="shrink-0 rounded-full border border-white/10 bg-white/[0.02] px-4 py-2 font-mono text-[11px] uppercase tracking-[0.16em] text-neutral-200 transition hover:border-white/20"
            >
              {copied ? t('invite.copied') : t('invite.copy')}
            </button>
          </div>
          <span role="status" aria-live="polite" className="sr-only">
            {copied ? t('invite.copied') : ''}
          </span>
        </div>
      )}
    </div>
  );
}

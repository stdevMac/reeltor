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
import {
  APP_BTN_PRIMARY,
  APP_BTN_SECONDARY,
  APP_EYEBROW,
  APP_INPUT,
  APP_PANEL,
} from '@/components/app-chrome';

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
        method="post"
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
            className={`mt-1.5 ${APP_INPUT}`}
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
            className={`mt-1.5 cursor-pointer ${APP_INPUT}`}
          >
            {roleOptions.map((value) => (
              <option key={value} value={value}>
                {roleLabel(value)}
              </option>
            ))}
          </select>
          <p id={roleHelpId} className="mt-2 text-xs leading-relaxed text-neutral-500">
            {roleHelp(selectedRole)}
          </p>
          {!canManageManagers && (
            <p className="mt-1.5 text-xs leading-relaxed text-neutral-500">
              {t('roles.ownerOnlyManagers')}
            </p>
          )}
        </div>

        <button
          type="submit"
          disabled={pending}
          className={APP_BTN_PRIMARY}
        >
          {pending ? t('invite.sending') : t('invite.cta')}
        </button>
      </form>

      {seatBillingOn && (
        <p className="mt-3 text-xs tabular-nums text-neutral-500" data-testid="invite-seat-note">
          {seatPriceUsd != null
            ? t(seatNoteKey, { amount: `US$ ${seatPriceUsd}` })
            : t('invite.seatNoteNoAmount')}
        </p>
      )}

      {link && (
        <div className={`mt-5 ${APP_PANEL}`}>
          <div className={`${APP_EYEBROW} text-neutral-400`}>
            {t('invite.linkLabel')}
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <code className="min-w-0 flex-1 truncate font-mono text-xs text-neutral-300">
              {link}
            </code>
            <button
              type="button"
              onClick={() => void copyLink()}
              className={`${APP_BTN_SECONDARY} min-h-9 shrink-0 px-3 py-1.5 text-xs`}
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

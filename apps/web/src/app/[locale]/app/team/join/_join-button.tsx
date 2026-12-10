'use client';

import { useId, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from '@/i18n/navigation';
import { useToast } from '@/components/toast';
import { acceptInviteAction } from '../_actions';
import { teamErrorMessage } from '../_error-message';

export function JoinButton({
  token,
  accept,
  joining,
  success,
  mismatchTitle,
  mismatchBody,
  role,
  roleLabel,
  seatImpact,
}: {
  token: string;
  accept: string;
  joining: string;
  success: string;
  mismatchTitle: string;
  mismatchBody: string;
  /** Assigned invitation role — used for a11y / test hooks. */
  role?: 'manager' | 'agent' | 'viewer';
  /** Localized role label (Manager / Agent / Viewer). */
  roleLabel?: string;
  /** Pre-acceptance seat impact line (already localized). */
  seatImpact?: string;
}) {
  const t = useTranslations('team');
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [done, setDone] = useState(false);
  const [mismatch, setMismatch] = useState(false);
  const seatImpactId = useId();

  // Email mismatch is not a transient failure: retrying under the same account
  // can never succeed. Replace the button with the dedicated explanation so the
  // visitor knows to sign in with the invited email, instead of a vanishing toast.
  if (mismatch) {
    return (
      <div data-testid="join-mismatch" className="text-center">
        <p className="text-[15px] font-medium text-neutral-100">
          {mismatchTitle}
        </p>
        <p className="mt-1.5 text-[13.5px] leading-relaxed text-neutral-400">
          {mismatchBody}
        </p>
      </div>
    );
  }

  return (
    <div className="flex w-full max-w-full flex-col items-center">
      {seatImpact ? (
        <span id={seatImpactId} className="sr-only">
          {seatImpact}
        </span>
      ) : null}
      <button
        type="button"
        data-role={role}
        data-role-label={roleLabel ?? ''}
        aria-label={accept}
        aria-describedby={seatImpact ? seatImpactId : undefined}
        disabled={pending || done}
        onClick={() =>
          startTransition(async () => {
            const res = await acceptInviteAction({ token });
            if (res.ok) {
              setDone(true);
              toast.success(success);
              router.push('/app');
              router.refresh();
            } else if (res.error === 'invitation_email_mismatch') {
              setMismatch(true);
            } else if (res.error === 'seat_limit_reached') {
              // Accept-time race: another join filled the last seat after render.
              // Never surface owner-facing errors.seat_limit_reached ("upgrade /
              // remove a member") — invitees can only contact the team owner.
              toast.error(t('join.unavailableFull'));
            } else {
              toast.error(teamErrorMessage(res.error, t));
            }
          })
        }
        className="inline-flex max-w-full items-center justify-center gap-2 rounded-full bg-sand-200 px-5 py-2.5 text-[14px] font-medium text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.5)] transition active:scale-[0.98] hover:bg-sand-100 disabled:opacity-50"
      >
        <span className="truncate">{pending ? joining : accept}</span>
      </button>
    </div>
  );
}

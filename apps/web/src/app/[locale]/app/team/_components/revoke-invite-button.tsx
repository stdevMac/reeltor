'use client';

import { useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from '@/i18n/navigation';
import { useToast } from '@/components/toast';
import { revokeInviteAction } from '../_actions';
import { teamErrorMessage } from '../_error-message';

/** Ghost button that cancels a pending invitation. Manager-only. */
export function RevokeInviteButton({
  inviteId,
  label,
}: {
  inviteId: string;
  label: string;
}) {
  const t = useTranslations('team');
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();

  return (
    <button
      type="button"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const res = await revokeInviteAction({ inviteId });
          if (res.ok) {
            router.refresh();
          } else {
            toast.error(teamErrorMessage(res.error, t));
          }
        })
      }
      className="shrink-0 rounded-full border border-white/10 bg-white/[0.02] px-4 py-2 font-mono text-[11px] uppercase tracking-[0.16em] text-neutral-200 transition hover:border-white/20 disabled:opacity-50"
    >
      {label}
    </button>
  );
}

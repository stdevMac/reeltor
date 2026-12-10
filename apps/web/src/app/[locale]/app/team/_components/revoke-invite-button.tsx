'use client';

import { useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from '@/i18n/navigation';
import { useToast } from '@/components/toast';
import { revokeInviteAction } from '../_actions';
import { teamErrorMessage } from '../_error-message';
import { APP_BTN_SECONDARY } from '@/components/app-chrome';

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
      className={`${APP_BTN_SECONDARY} min-h-9 shrink-0 px-3 py-1.5 text-xs`}
    >
      {label}
    </button>
  );
}

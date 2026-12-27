'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { APP_BTN_SECONDARY } from '@/components/app-chrome';

/**
 * Copies a pending invitation's join link. Without an email provider this link
 * is the only way to reach the invitee, so it stays available until accepted.
 */
export function CopyInviteLink({ locale, token }: { locale: string; token: string }) {
  const t = useTranslations('team');
  const [copied, setCopied] = useState(false);
  const [link, setLink] = useState<string | null>(null);

  async function copy() {
    const url = `${window.location.origin}/${locale}/app/team/join?token=${token}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Plain http has no clipboard: show the link so it can be selected.
      setLink(url);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void copy()}
        className={`${APP_BTN_SECONDARY} min-h-9 shrink-0 px-3 py-1.5 text-xs`}
      >
        <span aria-live="polite">{copied ? t('invite.copied') : t('pending.copyLink')}</span>
      </button>
      {link && (
        <code className="order-last w-full break-all font-mono text-xs text-neutral-300">
          {link}
        </code>
      )}
    </>
  );
}

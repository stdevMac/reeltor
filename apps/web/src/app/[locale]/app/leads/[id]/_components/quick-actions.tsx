'use client';

import { useState } from 'react';
import { Copy, Check, WhatsappLogo } from '@phosphor-icons/react';
import { APP_BADGE, APP_BTN_SECONDARY } from '@/components/app-chrome';

interface Props {
  phone: string | null;
  labels: {
    copy: string;
    copied: string;
    openWhatsapp: string;
    webContact: string;
  };
}

// Header quick-actions for a lead. Renders Copy + WhatsApp shortcuts when
// the lead has a phone-derived JID; falls back to a small "Web contact"
// badge for buyers who arrived via the public contact form.
export function QuickActions({ phone, labels }: Props) {
  const [copied, setCopied] = useState(false);

  if (!phone) {
    return (
      <span className={`${APP_BADGE} min-h-9 px-3 py-1 text-neutral-300`}>
        {labels.webContact}
      </span>
    );
  }

  const digits = phone.replace(/\D/g, '');

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(phone);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      // Clipboard API may be blocked in some browsers; fail quiet.
    }
  };

  return (
    <div className="inline-flex items-center gap-1.5">
      <button
        type="button"
        onClick={onCopy}
        className={`${APP_BTN_SECONDARY} min-h-9 px-3 py-1.5 text-xs`}
      >
        {copied ? (
          <Check size={13} weight="bold" aria-hidden="true" />
        ) : (
          <Copy size={13} aria-hidden="true" />
        )}
        <span>{copied ? labels.copied : labels.copy}</span>
      </button>
      <a
        href={`https://wa.me/${digits}`}
        target="_blank"
        rel="noopener noreferrer"
        className={`${APP_BTN_SECONDARY} min-h-9 border-sand-300/40 bg-sand-300/[0.08] px-3 py-1.5 text-xs text-sand-100 hover:bg-sand-300/[0.14]`}
      >
        <WhatsappLogo size={13} weight="fill" aria-hidden="true" />
        <span>{labels.openWhatsapp}</span>
      </a>
    </div>
  );
}

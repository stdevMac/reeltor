'use client';

import { useState } from 'react';
import { Copy, Check, WhatsappLogo } from '@phosphor-icons/react';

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
      <span className="inline-flex items-center rounded-full border border-white/10 bg-white/[0.02] px-3 py-1 font-mono text-[10.5px] uppercase tracking-[0.16em] text-neutral-300">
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
        className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.02] px-3 text-[12px] text-neutral-200 transition hover:border-white/20 hover:bg-white/[0.04]"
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
        className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-sand-300/40 bg-sand-300/[0.06] px-3 text-[12px] font-medium text-sand-100 transition hover:bg-sand-300/[0.12]"
      >
        <WhatsappLogo size={13} weight="fill" aria-hidden="true" />
        <span>{labels.openWhatsapp}</span>
      </a>
    </div>
  );
}

'use client';

import { useEffect, useRef, useState } from 'react';
import { Copy, Check, WhatsappLogo } from '@phosphor-icons/react';
import { buildWaHref } from './share-text';

export interface ShareVideoActionsProps {
  /** Absolute public URL that will be copied to the clipboard. */
  publicUrl: string;
  /** Pre-built WhatsApp message text (address + url, built by the caller). */
  waText: string;
  /** Optional phone number in any format — non-digits are stripped.
   *  When omitted the universal wa.me shareless form is used. */
  waPhoneDigits?: string;
  labels: {
    copy: string;
    copied: string;
    whatsapp: string;
  };
  /** Controls padding and text scale. Defaults to 'md'. */
  size?: 'sm' | 'md';
}

/**
 * Two-action share bar: "Copy link" (neutral outline, secondary) + "WhatsApp"
 * (sand, primary). Receives labels as props so a parent server component can
 * call useTranslations once and pass them down — this component stays a pure
 * client leaf.
 */
export function ShareVideoActions({
  publicUrl,
  waText,
  waPhoneDigits,
  labels,
  size = 'md',
}: ShareVideoActionsProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Clear the timer on unmount to prevent setting state on an unmounted
  // component (which would produce a React warning).
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(publicUrl);
      setCopied(true);
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard API blocked (insecure context, denied permission) — fail silently.
    }
  }

  const waHref = buildWaHref({ phoneDigits: waPhoneDigits, text: waText });

  const smClasses = 'min-h-8 gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium';
  const mdClasses = 'min-h-9 gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium';
  const sizeClasses = size === 'sm' ? smClasses : mdClasses;
  const iconSize = size === 'sm' ? 13 : 14;

  return (
    <div className="inline-flex items-center gap-2">
      {/* Copy link — secondary / neutral outline */}
      <button
        type="button"
        onClick={() => void handleCopy()}
        aria-label={labels.copy}
        className={
          'inline-flex items-center border border-white/[0.08] bg-surface-elevated text-neutral-200 outline-none transition-colors duration-150 ease-out hover:border-white/[0.16] hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas ' +
          sizeClasses
        }
      >
        {copied ? (
          <Check size={iconSize} weight="bold" aria-hidden="true" />
        ) : (
          <Copy size={iconSize} aria-hidden="true" />
        )}
        <span>{copied ? labels.copied : labels.copy}</span>
      </button>

      {/* Live region so screen readers catch the transient "Copied" flip */}
      <span role="status" aria-live="polite" className="sr-only">
        {copied ? labels.copied : ''}
      </span>

      {/* WhatsApp — primary / sand */}
      <a
        href={waHref}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={labels.whatsapp}
        className={
          'inline-flex items-center border border-sand-300/40 bg-sand-300/[0.08] text-sand-100 outline-none transition-colors duration-150 ease-out hover:border-sand-300/60 hover:bg-sand-300/[0.14] focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas ' +
          sizeClasses
        }
      >
        <WhatsappLogo size={iconSize} weight="fill" aria-hidden="true" />
        <span>{labels.whatsapp}</span>
      </a>
    </div>
  );
}

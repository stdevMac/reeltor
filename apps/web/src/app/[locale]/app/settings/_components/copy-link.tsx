'use client';

import { useEffect, useRef, useState } from 'react';
import { useToast } from '@/components/toast';

async function writeClipboardText(value: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // Fall through to the legacy path below. Some browsers expose
      // navigator.clipboard but still reject it outside secure contexts.
    }
  }

  const textArea = document.createElement('textarea');
  textArea.value = value;
  textArea.setAttribute('readonly', '');
  textArea.style.position = 'fixed';
  textArea.style.left = '-9999px';
  textArea.style.top = '0';
  textArea.style.opacity = '0';

  const selection = window.getSelection();
  const previousRange =
    selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;

  document.body.appendChild(textArea);
  textArea.focus();
  textArea.select();

  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    textArea.remove();
    if (selection) {
      selection.removeAllRanges();
      if (previousRange) selection.addRange(previousRange);
    }
  }
}

export function CopyLink({
  value,
  copyLabel,
  copiedLabel,
  ariaLabel,
  errorLabel,
}: {
  value: string;
  copyLabel: string;
  copiedLabel: string;
  /** Optional accessible name. When several CopyLinks share a screen (e.g.
   *  one per listing row), pass a row-specific label so screen-reader users
   *  can tell them apart — the visible text stays the short "Copy link". */
  ariaLabel?: string;
  /** Optional localized failure message; when set, a failed copy fires an
   *  error toast instead of silently doing nothing. */
  errorLabel?: string;
}) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    },
    [],
  );

  async function copy() {
    if (await writeClipboardText(value)) {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      setCopied(true);
      copiedTimerRef.current = setTimeout(() => {
        setCopied(false);
        copiedTimerRef.current = null;
      }, 1500);
    } else if (errorLabel) {
      toast.error(errorLabel);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void copy()}
        aria-label={ariaLabel}
        className="inline-flex items-center gap-1.5 rounded-full border border-white/10 px-2.5 py-1.5 text-[12px] font-medium text-neutral-300 outline-none transition hover:border-sand-300/50 hover:text-sand-100 focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
      >
        {copied ? copiedLabel : copyLabel}
      </button>
      {/* Announce the transient "Copied" confirmation to assistive tech —
          the button label flips back after 1.5s, which SRs miss otherwise. */}
      <span role="status" aria-live="polite" className="sr-only">
        {copied ? copiedLabel : ''}
      </span>
    </>
  );
}

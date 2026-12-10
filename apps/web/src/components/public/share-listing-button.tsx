'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, ShareNetwork } from '@phosphor-icons/react';

/**
 * Buyer-facing "share this listing" control. Uses the native share sheet
 * where the browser has one (phones, Safari), otherwise copies the URL and
 * flips to a short "Copied" confirmation. Buyers forwarding a listing to a
 * partner is the cheapest distribution the agent gets, so it sits in the
 * header next to the price rather than buried below the gallery.
 */
export function ShareListingButton({
  url,
  title,
  labels,
  onShared,
}: {
  url: string;
  title: string;
  labels: { share: string; copied: string };
  /** Fires after a successful native share or clipboard copy (analytics). */
  onShared?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  async function handleShare() {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({ title, url });
        onShared?.();
        return;
      } catch {
        // User dismissed the sheet or the browser refused — fall through to copy.
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1800);
      onShared?.();
    } catch {
      // Clipboard unavailable (insecure context / denied) — nothing to show.
    }
  }

  return (
    <button
      type="button"
      onClick={() => void handleShare()}
      data-testid="share-listing"
      aria-live="polite"
      className="inline-flex min-h-11 items-center gap-2 rounded-full border border-white/[0.08] bg-surface-elevated px-4 text-sm font-medium text-neutral-100 transition-colors duration-150 ease-out hover:border-white/[0.16] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
    >
      {copied ? (
        <Check size={15} weight="bold" aria-hidden="true" />
      ) : (
        <ShareNetwork size={15} aria-hidden="true" />
      )}
      <span>{copied ? labels.copied : labels.share}</span>
    </button>
  );
}

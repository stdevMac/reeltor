'use client';

import { useState, useEffect } from 'react';
import { Confetti, X } from '@phosphor-icons/react';

/**
 * The "you're all set" celebration shown in place of the activation checklist
 * once all three milestones are complete — instead of the widget silently
 * vanishing. Dismissible; the dismissal persists in localStorage per-user.
 *
 * Renders nothing on the server and on the first client paint (state starts
 * false), then reveals after the mount effect reads localStorage — so there's
 * no hydration mismatch and no flash for users who already dismissed it.
 */
export function ActivationCelebration({
  userId,
  title,
  body,
  dismissLabel,
}: {
  userId: string;
  title: string;
  body: string;
  dismissLabel: string;
}) {
  const [show, setShow] = useState(false);
  const dismissKey = `reeltor:activation-celebrated:${userId}`;

  useEffect(() => {
    try {
      if (localStorage.getItem(dismissKey) !== '1') setShow(true);
    } catch {
      // localStorage unavailable (privacy mode) — show it; it just won't persist.
      setShow(true);
    }
  }, [dismissKey]);

  if (!show) return null;

  const dismiss = () => {
    try {
      localStorage.setItem(dismissKey, '1');
    } catch {
      /* best-effort */
    }
    setShow(false);
  };

  return (
    <section className="mb-8 animate-fade-in-up rounded-2xl border border-sand-300/25 bg-surface p-6 motion-reduce:animate-none">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <span
            aria-hidden="true"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sand-300/15 text-sand-200"
          >
            <Confetti size={20} weight="duotone" />
          </span>
          <div>
            <h2 className="text-base font-semibold text-sand-100">{title}</h2>
            <p className="mt-1 text-sm leading-relaxed text-neutral-300">{body}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label={dismissLabel}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-neutral-400 transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
        >
          <X size={16} weight="bold" aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}

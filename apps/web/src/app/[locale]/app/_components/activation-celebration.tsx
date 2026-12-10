'use client';

import { useState, useEffect } from 'react';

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
    <section className="mb-8 animate-fade-in-up rounded-2xl border border-sand-300/25 bg-sand-300/[0.05] p-5 md:p-6">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <span aria-hidden="true" className="text-[22px] leading-none">🎉</span>
          <div>
            <h2 className="text-[15px] font-semibold text-sand-100">{title}</h2>
            <p className="mt-1 text-[13px] leading-relaxed text-neutral-300">{body}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label={dismissLabel}
          className="shrink-0 rounded-md px-2 py-1 text-[14px] text-neutral-400 transition hover:bg-white/[0.05] hover:text-neutral-100"
        >
          ✕
        </button>
      </div>
    </section>
  );
}

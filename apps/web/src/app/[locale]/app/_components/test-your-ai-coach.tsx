'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';

const STORAGE_PREFIX = 'reeltor:test-ai-coach-dismissed:';

/**
 * One-shot post-activation coach: send a test buyer message so the agent
 * experiences the aha moment (AI answers + escalation path) on day zero.
 */
export function TestYourAiCoach({
  userId,
  locale,
  workWhatsappReady,
  hasActiveListing,
  labels,
}: {
  userId: string;
  locale: string;
  workWhatsappReady: boolean;
  hasActiveListing: boolean;
  labels: {
    title: string;
    body: string;
    step1: string;
    step2: string;
    step3: string;
    ctaWhatsapp: string;
    ctaListing: string;
    dismiss: string;
  };
}) {
  const storageKey = `${STORAGE_PREFIX}${userId}`;
  const [dismissed, setDismissed] = useState(true); // SSR-safe: hide until mount

  useEffect(() => {
    try {
      setDismissed(window.localStorage.getItem(storageKey) === '1');
    } catch {
      setDismissed(false);
    }
  }, [storageKey]);

  if (dismissed) return null;
  // Only show once the agent is close enough that a test message can work.
  if (!workWhatsappReady && !hasActiveListing) return null;

  const dismiss = () => {
    try {
      window.localStorage.setItem(storageKey, '1');
    } catch {
      /* ignore */
    }
    setDismissed(true);
  };

  return (
    <aside
      data-testid="test-your-ai-coach"
      className="rounded-2xl border border-sand-300/25 bg-sand-300/[0.05] px-5 py-5"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[12px] font-semibold uppercase tracking-[0.08em] text-sand-200">
            {labels.title}
          </p>
          <p className="mt-2 max-w-[62ch] text-[14px] leading-relaxed text-neutral-200">
            {labels.body}
          </p>
        </div>
        <button
          type="button"
          onClick={dismiss}
          className="-my-1.5 inline-flex min-h-8 shrink-0 items-center text-[12.5px] font-medium text-neutral-500 hover:text-neutral-300"
        >
          {labels.dismiss}
        </button>
      </div>
      <ol className="mt-4 space-y-2 text-[13.5px] text-neutral-300">
        <li className="flex gap-2">
          <span className="font-display text-[12px] font-semibold text-sand-200/80">01</span>
          <span>{labels.step1}</span>
        </li>
        <li className="flex gap-2">
          <span className="font-display text-[12px] font-semibold text-sand-200/80">02</span>
          <span>{labels.step2}</span>
        </li>
        <li className="flex gap-2">
          <span className="font-display text-[12px] font-semibold text-sand-200/80">03</span>
          <span>{labels.step3}</span>
        </li>
      </ol>
      <div className="mt-4 flex flex-wrap gap-2">
        {!workWhatsappReady && (
          <Link
            href={`/${locale}/app/whatsapp`}
            className="inline-flex rounded-full bg-sand-200 px-4 py-2 text-[13px] font-medium text-neutral-950 transition hover:bg-sand-100"
          >
            {labels.ctaWhatsapp}
          </Link>
        )}
        {!hasActiveListing && (
          <Link
            href={`/${locale}/app/listings/new`}
            className="inline-flex rounded-full border border-sand-300/40 bg-sand-300/[0.06] px-4 py-2 text-[13px] font-medium text-sand-100 transition hover:bg-sand-300/[0.12]"
          >
            {labels.ctaListing}
          </Link>
        )}
        {workWhatsappReady && hasActiveListing && (
          <Link
            href={`/${locale}/app/whatsapp`}
            className="inline-flex rounded-full bg-sand-200 px-4 py-2 text-[13px] font-medium text-neutral-950 transition hover:bg-sand-100"
          >
            {labels.ctaWhatsapp}
          </Link>
        )}
      </div>
    </aside>
  );
}

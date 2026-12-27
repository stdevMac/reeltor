'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { APP_BTN_PRIMARY, APP_BTN_SECONDARY, APP_EYEBROW } from '@/components/app-chrome';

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
  whatsappEnabled = true,
  storefrontHref = null,
  labels,
}: {
  userId: string;
  locale: string;
  workWhatsappReady: boolean;
  hasActiveListing: boolean;
  whatsappEnabled?: boolean;
  storefrontHref?: string | null;
  labels: {
    title: string;
    body: string;
    step1: string;
    step1WebChat?: string;
    step2: string;
    step3: string;
    step3WebChat?: string;
    ctaWhatsapp: string;
    ctaWebChat?: string;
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
      className="rounded-2xl border border-sand-300/25 bg-surface p-6"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className={`${APP_EYEBROW} text-sand-200`}>
            {labels.title}
          </p>
          <p className="mt-2 max-w-[62ch] text-sm leading-relaxed text-neutral-200">
            {labels.body}
          </p>
        </div>
        <button
          type="button"
          onClick={dismiss}
          className="-my-1.5 inline-flex min-h-8 shrink-0 items-center rounded-lg px-2 text-xs font-medium text-neutral-400 transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-neutral-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
        >
          {labels.dismiss}
        </button>
      </div>
      <ol className="mt-4 space-y-2 text-sm text-neutral-300">
        <li className="flex gap-2">
          <span className="font-display text-xs font-semibold tabular-nums text-sand-200/80">01</span>
          <span>{!whatsappEnabled && labels.step1WebChat ? labels.step1WebChat : labels.step1}</span>
        </li>
        <li className="flex gap-2">
          <span className="font-display text-xs font-semibold tabular-nums text-sand-200/80">02</span>
          <span>{labels.step2}</span>
        </li>
        <li className="flex gap-2">
          <span className="font-display text-xs font-semibold tabular-nums text-sand-200/80">03</span>
          <span>{!whatsappEnabled && labels.step3WebChat ? labels.step3WebChat : labels.step3}</span>
        </li>
      </ol>
      <div className="mt-4 flex flex-wrap gap-2">
        {!whatsappEnabled ? (
          <>
            {storefrontHref && (
              <Link
                href={storefrontHref}
                className={APP_BTN_PRIMARY}
              >
                {labels.ctaWebChat ?? labels.ctaWhatsapp}
              </Link>
            )}
            {!hasActiveListing && (
              <Link
                href={`/${locale}/app/listings/new`}
                className={`${APP_BTN_SECONDARY} border-sand-300/35 text-sand-100 hover:border-sand-300/55`}
              >
                {labels.ctaListing}
              </Link>
            )}
          </>
        ) : (
          <>
            {!workWhatsappReady && (
              <Link
                href={`/${locale}/app/whatsapp`}
                className={APP_BTN_PRIMARY}
              >
                {labels.ctaWhatsapp}
              </Link>
            )}
            {!hasActiveListing && (
              <Link
                href={`/${locale}/app/listings/new`}
                className={`${APP_BTN_SECONDARY} border-sand-300/35 text-sand-100 hover:border-sand-300/55`}
              >
                {labels.ctaListing}
              </Link>
            )}
            {workWhatsappReady && hasActiveListing && (
              <Link
                href={`/${locale}/app/whatsapp`}
                className={APP_BTN_PRIMARY}
              >
                {labels.ctaWhatsapp}
              </Link>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CircleNotch, WhatsappLogo, X } from '@phosphor-icons/react';
import {
  buildWhatsAppShare,
  parseRevealForce,
  revealStorageKey,
  shouldRevealOnLoad,
} from './video-reveal.logic';
import {
  APP_BTN_PRIMARY,
  APP_CARD,
  APP_EYEBROW,
} from '@/components/app-chrome';

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

export interface VideoRevealLabels {
  eyebrow: string; // "YOUR REEL IS READY"
  title: string; // warm headline
  shareWhatsApp: string; // primary CTA
  shareMessage: string; // pre-filled wa message template ({address} {url})
  copyLink: string;
  copied: string;
  viewReel: string; // dismiss
  saveVertical: string; // optional 9:16 download
  close: string; // aria-label for close button
}

interface VideoRevealProps {
  videoId: string;
  status: string;
  /** ISO timestamp of the finished render; null when the row never got one. */
  completedAt: string | null;
  address: string;
  publicSlug: string | null;
  locale: string;
  labels: VideoRevealLabels;
}

interface VideoApiData {
  masterDownloadUrl: string | null;
  url9x16: string | null;
  publicSlug: string | null;
}

/* ------------------------------------------------------------------ */
/*  VideoReveal                                                        */
/* ------------------------------------------------------------------ */

export function VideoReveal({
  videoId,
  status,
  completedAt,
  address,
  publicSlug,
  locale,
  labels,
}: VideoRevealProps) {
  const [open, setOpen] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [verticalUrl, setVerticalUrl] = useState<string | null>(null);
  const [slug, setSlug] = useState<string | null>(publicSlug);
  const [copied, setCopied] = useState(false);
  const primaryRef = useRef<HTMLAnchorElement | HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef<Element | null>(null);

  /* ---------- Decide whether to fire, once, on mount --------------- */
  useEffect(() => {
    const force = parseRevealForce(
      new URLSearchParams(window.location.search).get('reveal'),
    );
    let alreadyCelebrated = false;
    try {
      alreadyCelebrated =
        window.localStorage.getItem(revealStorageKey(videoId)) === '1';
    } catch {
      // Private mode / storage disabled — treat as not-yet-celebrated.
    }

    if (!shouldRevealOnLoad({ status, alreadyCelebrated, force, completedAt }))
      return;

    // A forced demo (`?reveal=1`) should be re-watchable, so it never burns
    // the guard. Every organic fire writes the guard immediately so a refresh
    // or a StrictMode double-mount can't double-celebrate.
    if (force !== 'on') {
      try {
        window.localStorage.setItem(revealStorageKey(videoId), '1');
      } catch {
        /* ignore */
      }
    }

    restoreFocusRef.current = document.activeElement;
    setOpen(true);
  }, [videoId, status, completedAt]);

  /* ---------- Fetch the presigned master + vertical for preview ---- */
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/videos/${videoId}`);
        if (!res.ok) return;
        const data = (await res.json()) as VideoApiData;
        if (cancelled) return;
        setPreviewUrl(data.masterDownloadUrl);
        setVerticalUrl(data.url9x16);
        if (data.publicSlug) setSlug(data.publicSlug);
      } catch {
        /* preview is optional — the moment still lands without it */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, videoId]);

  /* ---------- Body scroll lock + focus management while open ------- */
  const close = useCallback(() => {
    setOpen(false);
    if (restoreFocusRef.current instanceof HTMLElement) {
      restoreFocusRef.current.focus();
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    primaryRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, close]);

  if (!open) return null;

  /* ---------- Derived share targets -------------------------------- */
  const origin =
    typeof window !== 'undefined' ? window.location.origin : '';
  const reelUrl = slug ? `${origin}/${locale}/v/${slug}` : null;
  const whatsappUrl = buildWhatsAppShare({
    url: reelUrl,
    address,
    message: labels.shareMessage,
  });

  async function handleCopy() {
    if (!reelUrl) return;
    try {
      await navigator.clipboard.writeText(reelUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      /* no-op */
    }
  }

  const headingId = 'video-reveal-title';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={headingId}
      data-testid="video-reveal"
      className="reveal-backdrop fixed inset-0 z-[60] flex items-center justify-center bg-canvas/85 p-4 backdrop-blur-xl"
      onMouseDown={(e) => {
        // Backdrop click (not a click that started inside the card) closes.
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className={`${APP_CARD} reveal-card relative w-full max-w-md overflow-hidden border-sand-200/25 p-6 shadow-2xl shadow-black/50 sm:p-7`}>
        {/* Close */}
        <button
          type="button"
          onClick={close}
          aria-label={labels.close}
          className="absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-lg text-neutral-400 transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-neutral-100"
        >
          <X size={16} weight="bold" aria-hidden="true" />
        </button>

        {/* Eyebrow */}
        <p className={`${APP_EYEBROW} text-sand-300`}>
          {labels.eyebrow}
        </p>

        {/* Headline + address */}
        <h2
          id={headingId}
          className="font-display mt-3 text-2xl font-semibold leading-tight tracking-tight tabular-nums text-neutral-50"
        >
          {labels.title}
        </h2>
        {address && (
          <p className="mt-1.5 text-sm text-neutral-400">{address}</p>
        )}

        {/* The reel itself, framed */}
        <div className="mt-5 overflow-hidden rounded-xl border border-white/[0.08] bg-black">
          {previewUrl ? (
            <video
              src={previewUrl}
              autoPlay
              muted
              loop
              playsInline
              className="aspect-video w-full"
            />
          ) : (
            <div className="flex aspect-video items-center justify-center">
              <CircleNotch
                size={20}
                weight="bold"
                aria-hidden="true"
                className="animate-spin text-sand-200 motion-reduce:animate-none"
              />
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="mt-6 space-y-3">
          {whatsappUrl ? (
            <a
              ref={primaryRef as React.RefObject<HTMLAnchorElement>}
              href={whatsappUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={`${APP_BTN_PRIMARY} w-full py-2.5`}
            >
              <WhatsappLogo size={16} weight="fill" aria-hidden="true" />
              {labels.shareWhatsApp}
            </a>
          ) : (
            // No public slug yet → don't offer a dead share link; make
            // "View reel" the primary instead so the button still focuses.
            <button
              ref={primaryRef as React.RefObject<HTMLButtonElement>}
              type="button"
              onClick={close}
              className={`${APP_BTN_PRIMARY} w-full py-2.5`}
            >
              {labels.viewReel}
            </button>
          )}

          <div className="flex items-center justify-center gap-5">
            {reelUrl && (
              <button
                type="button"
                onClick={handleCopy}
                className="text-xs font-medium text-neutral-400 transition-colors duration-150 ease-out hover:text-neutral-100"
              >
                {copied ? labels.copied : labels.copyLink}
              </button>
            )}
            {verticalUrl && (
              <button
                type="button"
                onClick={() => window.open(verticalUrl, '_blank')}
                className="text-xs font-medium text-neutral-400 transition-colors duration-150 ease-out hover:text-neutral-100"
              >
                {labels.saveVertical}
              </button>
            )}
            {whatsappUrl && (
              <button
                type="button"
                onClick={close}
                className="text-xs font-medium text-neutral-400 transition-colors duration-150 ease-out hover:text-neutral-100"
              >
                {labels.viewReel}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  buildWhatsAppShare,
  parseRevealForce,
  revealStorageKey,
  shouldRevealOnLoad,
} from './video-reveal.logic';
import { APP_EYEBROW } from '@/components/app-chrome';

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
  close: string; // aria-label for ✕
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
/*  Confetti — a single restrained, one-shot drift in brand colors.    */
/*  Sand / emerald / warm-white only (no purple/blue per project rule).*/
/* ------------------------------------------------------------------ */

const CONFETTI_COLORS = ['#e7d8c2', '#d8c3a3', '#6ee7b7', '#f4ede2'];
const CONFETTI_COUNT = 28;

interface ConfettiPiece {
  left: number;
  delay: number;
  duration: number;
  size: number;
  color: string;
  rounded: boolean;
}

function makeConfetti(): ConfettiPiece[] {
  return Array.from({ length: CONFETTI_COUNT }, (_, i) => ({
    left: (i / CONFETTI_COUNT) * 100 + (Math.random() * 6 - 3),
    delay: Math.random() * 320,
    duration: 1800 + Math.random() * 900,
    size: 5 + Math.random() * 6,
    color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
    rounded: i % 2 === 0,
  }));
}

function Confetti() {
  // Generated once, client-side only (the overlay never SSRs), so there's no
  // hydration concern despite the randomness.
  const [pieces] = useState<ConfettiPiece[]>(makeConfetti);
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      {pieces.map((p, i) => (
        <span
          key={i}
          className="confetti-piece absolute top-0 block"
          style={{
            left: `${p.left}%`,
            width: `${p.size}px`,
            height: `${p.size}px`,
            backgroundColor: p.color,
            borderRadius: p.rounded ? '9999px' : '2px',
            animationDelay: `${p.delay}ms`,
            animationDuration: `${p.duration}ms`,
          }}
        />
      ))}
    </div>
  );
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
  const [reduceMotion, setReduceMotion] = useState(false);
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
    setReduceMotion(
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    );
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
      className="reveal-backdrop fixed inset-0 z-[60] flex items-center justify-center bg-canvas/80 p-4 backdrop-blur-xl"
      onMouseDown={(e) => {
        // Backdrop click (not a click that started inside the card) closes.
        if (e.target === e.currentTarget) close();
      }}
    >
      {!reduceMotion && <Confetti />}

      <div className="reveal-card relative w-full max-w-md overflow-hidden rounded-[2.5rem] border border-sand-200/30 bg-canvas/95 p-7 shadow-2xl shadow-black/50 sm:p-8">
        {/* Close */}
        <button
          type="button"
          onClick={close}
          aria-label={labels.close}
          className="absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-full text-neutral-400 transition hover:bg-white/[0.06] hover:text-neutral-100"
        >
          <svg
            className="h-4 w-4"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        </button>

        {/* Eyebrow */}
        <p className={`${APP_EYEBROW} text-sand-300`}>
          {labels.eyebrow}
        </p>

        {/* Headline + address */}
        <h2
          id={headingId}
          className="font-display mt-3 text-[26px] font-semibold leading-[1.08] tracking-tighter text-neutral-50"
        >
          {labels.title}
        </h2>
        {address && (
          <p className="mt-1.5 text-[13.5px] text-neutral-400">{address}</p>
        )}

        {/* The reel itself, framed */}
        <div className="mt-5 overflow-hidden rounded-2xl border border-white/[0.08] bg-black">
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
              <span className="inline-block h-5 w-5 animate-spin rounded-full border-2 border-sand-300/40 border-t-sand-200" />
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
              className="flex w-full items-center justify-center gap-2 rounded-full bg-sand-200 px-5 py-3 text-[14px] font-medium text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.5)] transition hover:bg-sand-100 active:scale-[0.99]"
            >
              <WhatsAppGlyph />
              {labels.shareWhatsApp}
            </a>
          ) : (
            // No public slug yet → don't offer a dead share link; make
            // "View reel" the primary instead so the button still focuses.
            <button
              ref={primaryRef as React.RefObject<HTMLButtonElement>}
              type="button"
              onClick={close}
              className="flex w-full items-center justify-center gap-2 rounded-full bg-sand-200 px-5 py-3 text-[14px] font-medium text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.5)] transition hover:bg-sand-100 active:scale-[0.99]"
            >
              {labels.viewReel}
            </button>
          )}

          <div className="flex items-center justify-center gap-5">
            {reelUrl && (
              <button
                type="button"
                onClick={handleCopy}
                className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-neutral-400 transition hover:text-neutral-100"
              >
                {copied ? labels.copied : labels.copyLink}
              </button>
            )}
            {verticalUrl && (
              <button
                type="button"
                onClick={() => window.open(verticalUrl, '_blank')}
                className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-neutral-400 transition hover:text-neutral-100"
              >
                {labels.saveVertical}
              </button>
            )}
            {whatsappUrl && (
              <button
                type="button"
                onClick={close}
                className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-neutral-400 transition hover:text-neutral-100"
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

function WhatsAppGlyph() {
  return (
    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
      <path d="M12.04 2c-5.46 0-9.91 4.45-9.91 9.91 0 1.75.46 3.45 1.32 4.95L2 22l5.25-1.38a9.9 9.9 0 0 0 4.79 1.22h.01c5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.82 9.82 0 0 0 12.04 2Zm0 18.15h-.01a8.2 8.2 0 0 1-4.18-1.15l-.3-.18-3.11.82.83-3.04-.2-.31a8.23 8.23 0 0 1-1.26-4.39c0-4.54 3.7-8.24 8.24-8.24a8.2 8.2 0 0 1 5.83 2.42 8.18 8.18 0 0 1 2.41 5.83c0 4.54-3.7 8.24-8.24 8.24Zm4.52-6.16c-.25-.12-1.47-.72-1.69-.81-.23-.08-.39-.12-.56.13-.16.25-.64.81-.79.97-.14.17-.29.19-.54.06-.25-.12-1.05-.39-1.99-1.23-.74-.66-1.23-1.47-1.38-1.72-.14-.25-.01-.38.11-.51.11-.11.25-.29.37-.43.13-.14.17-.25.25-.41.08-.17.04-.31-.02-.43-.06-.12-.56-1.34-.76-1.84-.2-.48-.41-.42-.56-.43h-.48c-.17 0-.43.06-.66.31-.22.25-.86.85-.86 2.07 0 1.22.89 2.4 1.01 2.56.12.17 1.75 2.67 4.23 3.74.59.26 1.05.41 1.41.52.59.19 1.13.16 1.56.1.48-.07 1.47-.6 1.68-1.18.21-.58.21-1.07.14-1.18-.06-.1-.22-.16-.47-.28Z" />
    </svg>
  );
}

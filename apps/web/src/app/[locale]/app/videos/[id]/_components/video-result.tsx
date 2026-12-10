'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { formatLocalDate } from '@/lib/day-range';
import { APP_EYEBROW } from '@/components/app-chrome';

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

interface VideoResultProps {
  videoId: string;
  publicSlug: string | null;
  listingId: string | null;
  address: string;
  showHeading?: boolean;
  timeZone?: string;
  versionHistory: Array<{
    id: string;
    vibe: string;
    vibeLabel: string;
    createdAt: string;
    isCurrent: boolean;
  }>;
  labels: Record<string, string>;
}

type ExportKind = '16:9' | '9:16' | '1:1' | 'whatsapp' | 'portal';

interface VideoApiData {
  masterDownloadUrl: string | null;
  url9x16: string | null;
  url1x1: string | null;
  urlWhatsapp: string | null;
  url16x9Unbranded: string | null;
  whatsappCutBytes?: number | null;
  publicSlug: string | null;
  viewCount: number;
  listingId: string | null;
}

/* ------------------------------------------------------------------ */
/*  Constants                                                          */
/* ------------------------------------------------------------------ */

const ASPECT_TABS: { key: ExportKind; labelKey: string }[] = [
  { key: '16:9', labelKey: 'aspect16x9' },
  { key: '9:16', labelKey: 'aspect9x16' },
  { key: '1:1', labelKey: 'aspect1x1' },
  { key: 'whatsapp', labelKey: 'exportWhatsapp' },
  { key: 'portal', labelKey: 'exportPortal' },
];

/* ------------------------------------------------------------------ */
/*  VideoResult                                                        */
/* ------------------------------------------------------------------ */

export function VideoResult({
  videoId,
  publicSlug: initialSlug,
  listingId,
  address,
  showHeading = true,
  timeZone = 'UTC',
  versionHistory,
  labels,
}: VideoResultProps) {
  const [masterUrl, setMasterUrl] = useState<string | null>(null);
  const [url9x16, setUrl9x16] = useState<string | null>(null);
  const [url1x1, setUrl1x1] = useState<string | null>(null);
  const [urlWhatsapp, setUrlWhatsapp] = useState<string | null>(null);
  const [url16x9Unbranded, setUrl16x9Unbranded] = useState<string | null>(null);
  const [slug, setSlug] = useState(initialSlug);
  const [viewCount, setViewCount] = useState(0);
  const [activeAspect, setActiveAspect] = useState<ExportKind>('16:9');
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const routeParams = useParams<{ locale: string }>();
  const locale = routeParams?.locale ?? 'en';
  const t = useTranslations('videoResult');

  /* ---------- Fetch presigned URLs on mount ------------------------ */

  useEffect(() => {
    let cancelled = false;

    async function load() {
      setLoadError(false);
      setLoading(true);
      try {
        const res = await fetch(`/api/videos/${videoId}`);
        if (!res.ok) {
          if (!cancelled) setLoadError(true);
          return;
        }
        const data = (await res.json()) as VideoApiData;
        if (cancelled) return;

        setMasterUrl(data.masterDownloadUrl);
        setUrl9x16(data.url9x16);
        setUrl1x1(data.url1x1);
        setUrlWhatsapp(data.urlWhatsapp ?? null);
        setUrl16x9Unbranded(data.url16x9Unbranded ?? null);
        setSlug(data.publicSlug);
        setViewCount(data.viewCount ?? 0);
      } catch {
        if (!cancelled) setLoadError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [videoId]);

  /* ---------- Derived values --------------------------------------- */

  const currentUrl =
    activeAspect === '9:16'
      ? url9x16
      : activeAspect === '1:1'
        ? url1x1
        : activeAspect === 'whatsapp'
          ? urlWhatsapp
          : activeAspect === 'portal'
            ? url16x9Unbranded
            : masterUrl;

  const publicUrl = slug ? `/${locale}/v/${slug}` : null;
  const fullPublicUrl =
    slug && typeof window !== 'undefined'
      ? `${window.location.origin}/${locale}/v/${slug}`
      : null;

  // Only show aspect tabs that have a URL
  const availableTabs = ASPECT_TABS.filter((tab) => {
    if (tab.key === '16:9') return !!masterUrl;
    if (tab.key === '9:16') return !!url9x16;
    if (tab.key === '1:1') return !!url1x1;
    if (tab.key === 'whatsapp') return !!urlWhatsapp;
    if (tab.key === 'portal') return !!url16x9Unbranded;
    return false;
  });

  /* ---------- Actions ---------------------------------------------- */

  function handleDownload() {
    if (currentUrl) window.open(currentUrl, '_blank');
  }

  async function handleCopyLink() {
    const url = fullPublicUrl ?? currentUrl;
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      /* no-op */
    }
  }

  function handleShareWhatsApp() {
    const url = fullPublicUrl ?? currentUrl;
    if (!url) return;
    window.open(
      `https://wa.me/?text=${encodeURIComponent(url)}`,
      '_blank',
    );
  }

  function handleShareEmail() {
    const url = fullPublicUrl ?? currentUrl;
    if (!url) return;
    window.open(
      `mailto:?subject=${encodeURIComponent(address)}&body=${encodeURIComponent(url)}`,
      '_blank',
    );
  }

  /* ---------- Render ----------------------------------------------- */

  if (loading) {
    return (
      <div
        className="mx-auto max-w-2xl py-12 text-center"
        role="status"
        aria-live="polite"
      >
        <div
          className="inline-block h-5 w-5 animate-spin rounded-full border-2 border-sand-300/40 border-t-sand-200"
          aria-hidden="true"
        />
        <p className="mt-4 text-sm text-neutral-400">{t('loading')}</p>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="mx-auto max-w-2xl py-12 text-center" role="alert">
        <p className="text-sm text-neutral-300">{t('loadError')}</p>
        <button
          type="button"
          onClick={() => {
            setLoading(true);
            setLoadError(false);
            void fetch(`/api/videos/${videoId}`)
              .then(async (res) => {
                if (!res.ok) throw new Error('fetch failed');
                const data = (await res.json()) as VideoApiData;
                setMasterUrl(data.masterDownloadUrl);
                setUrl9x16(data.url9x16);
                setUrl1x1(data.url1x1);
                setSlug(data.publicSlug);
                setViewCount(data.viewCount ?? 0);
              })
              .catch(() => setLoadError(true))
              .finally(() => setLoading(false));
          }}
          className="mt-4 rounded-full border border-white/10 px-4 py-2 text-sm font-medium text-neutral-200 transition hover:border-white/20"
        >
          {t('retryLoad')}
        </button>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl py-8">
      {/* Header */}
      {showHeading && address && (
        <h1 className="font-display text-[24px] font-semibold leading-[1.1] tracking-tighter text-neutral-50">
          {address}
        </h1>
      )}

      {/* Aspect ratio tabs */}
      {availableTabs.length > 0 && (
        <div className="mt-5 inline-flex rounded-lg border border-white/[0.06] bg-white/[0.02] p-1" role="tablist">
          {availableTabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={activeAspect === tab.key}
              onClick={() => setActiveAspect(tab.key)}
              className={`rounded-md px-3 py-1.5 text-[12.5px] font-medium transition ${
                activeAspect === tab.key
                  ? 'bg-sand-200 text-neutral-950'
                  : 'text-neutral-400 hover:text-neutral-200'
              }`}
            >
              {labels[tab.labelKey] ?? t(tab.labelKey as 'aspect16x9')}
            </button>
          ))}
        </div>
      )}

      {/* Video player */}
      <div className="mt-4 overflow-hidden rounded-xl border border-white/[0.06] bg-black">
        {currentUrl ? (
          <video
            key={currentUrl}
            src={currentUrl}
            autoPlay
            muted
            loop
            playsInline
            controls
            className={`w-full ${
              activeAspect === '9:16'
                ? 'mx-auto max-h-[70vh] max-w-[360px]'
                : activeAspect === '1:1'
                  ? 'mx-auto aspect-square max-h-[70vh]'
                  : 'aspect-video'
            }`}
          />
        ) : (
          <div className="flex aspect-video items-center justify-center">
            <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-neutral-500">
              {t('videoUnavailableAspect')}
            </p>
          </div>
        )}
      </div>

      {/* View count */}
      <p className="mt-3 font-mono text-[11px] uppercase tracking-[0.16em] text-neutral-500">
        {labels.viewCount?.replace('{count}', String(viewCount))}
      </p>

      {/* Action bar */}
      <div className="mt-5 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={handleDownload}
          disabled={!currentUrl}
          className="inline-flex items-center gap-1.5 rounded-full border border-white/10 px-4 py-2 font-mono text-[11px] uppercase tracking-[0.16em] text-neutral-200 transition hover:bg-white/[0.04] disabled:opacity-40"
        >
          <DownloadIcon />
          {labels.download}
        </button>

        <button
          type="button"
          onClick={handleCopyLink}
          className="inline-flex items-center gap-1.5 rounded-full border border-white/10 px-4 py-2 font-mono text-[11px] uppercase tracking-[0.16em] text-neutral-200 transition hover:bg-white/[0.04]"
        >
          <LinkIcon />
          {copied ? labels.copied : labels.copyLink}
        </button>

        <button
          type="button"
          onClick={handleShareWhatsApp}
          className="inline-flex items-center gap-1.5 rounded-full border border-white/10 px-4 py-2 font-mono text-[11px] uppercase tracking-[0.16em] text-neutral-200 transition hover:bg-white/[0.04]"
        >
          {labels.shareWhatsApp}
        </button>

        <button
          type="button"
          onClick={handleShareEmail}
          className="inline-flex items-center gap-1.5 rounded-full border border-white/10 px-4 py-2 font-mono text-[11px] uppercase tracking-[0.16em] text-neutral-200 transition hover:bg-white/[0.04]"
        >
          {labels.shareEmail}
        </button>

        {publicUrl && (
          <a
            href={publicUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-full border border-white/10 px-4 py-2 font-mono text-[11px] uppercase tracking-[0.16em] text-neutral-200 transition hover:bg-white/[0.04]"
          >
            {labels.viewPublicPage}
          </a>
        )}
      </div>

      {/* Version history */}
      {versionHistory.length > 1 && (
        <div className="mt-10 border-t border-white/[0.06] pt-6">
          <h2 className={`${APP_EYEBROW} text-sand-200`}>
            {labels.versionHistory}
          </h2>
          <div className="mt-3 flex gap-2 overflow-x-auto pb-2">
            {versionHistory.map((v) => (
              <Link
                key={v.id}
                href={`/${locale}/app/videos/${v.id}`}
                className={`shrink-0 rounded-lg border px-3 py-2 text-[12.5px] transition ${
                  v.isCurrent
                    ? 'border-sand-200/40 bg-sand-200/[0.08] text-sand-100'
                    : 'border-white/[0.06] bg-white/[0.02] text-neutral-400 hover:border-white/[0.12] hover:text-neutral-300'
                }`}
              >
                <span className="block font-medium">{v.vibeLabel}</span>
                <span className="mt-0.5 block font-mono text-[10px] text-neutral-500">
                  {formatLocalDate(locale, timeZone, new Date(v.createdAt))}
                </span>
                {v.isCurrent && (
                  <span className="mt-1 block font-mono text-[9.5px] uppercase tracking-[0.16em] text-sand-200">
                    {labels.currentVersion}
                  </span>
                )}
              </Link>
            ))}
          </div>
        </div>
      )}

      {/* Regenerate section */}
      {listingId && (
        <div className="mt-10 rounded-xl border border-white/[0.06] bg-white/[0.02] p-6 text-center">
          <h2 className="text-[15px] font-medium text-neutral-200">
            {labels.regenerateTitle}
          </h2>
          <Link
            href={`/${locale}/app/listings/${listingId}`}
            className="mt-4 inline-flex items-center gap-2 rounded-full bg-sand-200 px-5 py-2.5 text-[13.5px] font-medium text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.5)] transition hover:bg-sand-100 active:scale-[0.98]"
          >
            {labels.regenerateButton}
          </Link>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Inline icons                                                       */
/* ------------------------------------------------------------------ */

function DownloadIcon() {
  return (
    <svg
      className="h-3.5 w-3.5"
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={2}
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5 5-5M12 15V3"
      />
    </svg>
  );
}

function LinkIcon() {
  return (
    <svg
      className="h-3.5 w-3.5"
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={2}
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101M10.172 13.828a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1"
      />
    </svg>
  );
}

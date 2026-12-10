'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  ArrowUpRight,
  Check,
  CircleNotch,
  Copy,
  DownloadSimple,
  EnvelopeSimple,
  WhatsappLogo,
} from '@phosphor-icons/react';
import { formatLocalDate } from '@/lib/day-range';
import {
  APP_BADGE,
  APP_BTN_PRIMARY,
  APP_BTN_SECONDARY,
  APP_CARD,
  APP_EYEBROW,
} from '@/components/app-chrome';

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
        <CircleNotch
          size={20}
          weight="bold"
          aria-hidden="true"
          className="mx-auto animate-spin text-sand-200 motion-reduce:animate-none"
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
          className={`${APP_BTN_SECONDARY} mt-4`}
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
        <h1 className="font-display text-2xl font-semibold leading-tight tracking-tight text-neutral-50">
          {address}
        </h1>
      )}

      {/* Aspect ratio tabs */}
      {availableTabs.length > 0 && (
        <div className="mt-5 inline-flex flex-wrap rounded-xl border border-white/[0.08] bg-surface p-1" role="tablist">
          {availableTabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={activeAspect === tab.key}
              onClick={() => setActiveAspect(tab.key)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors duration-150 ease-out ${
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
      <div className="mt-4 overflow-hidden rounded-2xl border border-white/[0.08] bg-black">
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
            <p className="text-xs text-neutral-400">
              {t('videoUnavailableAspect')}
            </p>
          </div>
        )}
      </div>

      {/* View count */}
      <p className="mt-3 text-xs font-medium tabular-nums text-neutral-400">
        {labels.viewCount?.replace('{count}', String(viewCount))}
      </p>

      {/* Action bar */}
      <div className="mt-5 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={handleDownload}
          disabled={!currentUrl}
          className={`${APP_BTN_SECONDARY} min-h-9 px-3.5 py-1.5 text-xs`}
        >
          <DownloadSimple size={14} aria-hidden="true" />
          {labels.download}
        </button>

        <button
          type="button"
          onClick={handleCopyLink}
          className={`${APP_BTN_SECONDARY} min-h-9 px-3.5 py-1.5 text-xs`}
        >
          {copied ? (
            <Check size={14} weight="bold" aria-hidden="true" />
          ) : (
            <Copy size={14} aria-hidden="true" />
          )}
          {copied ? labels.copied : labels.copyLink}
        </button>

        <button
          type="button"
          onClick={handleShareWhatsApp}
          className={`${APP_BTN_SECONDARY} min-h-9 px-3.5 py-1.5 text-xs`}
        >
          <WhatsappLogo size={14} weight="fill" aria-hidden="true" />
          {labels.shareWhatsApp}
        </button>

        <button
          type="button"
          onClick={handleShareEmail}
          className={`${APP_BTN_SECONDARY} min-h-9 px-3.5 py-1.5 text-xs`}
        >
          <EnvelopeSimple size={14} aria-hidden="true" />
          {labels.shareEmail}
        </button>

        {publicUrl && (
          <a
            href={publicUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={`${APP_BTN_SECONDARY} min-h-9 px-3.5 py-1.5 text-xs`}
          >
            {labels.viewPublicPage}
            <ArrowUpRight size={13} aria-hidden="true" />
          </a>
        )}
      </div>

      {/* Version history */}
      {versionHistory.length > 1 && (
        <div className="mt-10 border-t border-white/[0.08] pt-6">
          <h2 className={`${APP_EYEBROW} text-sand-200`}>
            {labels.versionHistory}
          </h2>
          <div className="mt-3 flex gap-2 overflow-x-auto pb-2">
            {versionHistory.map((v) => (
              <Link
                key={v.id}
                href={`/${locale}/app/videos/${v.id}`}
                className={`shrink-0 rounded-xl border px-3.5 py-2.5 text-xs transition-colors duration-150 ease-out ${
                  v.isCurrent
                    ? 'border-sand-200/40 bg-sand-200/[0.08] text-sand-100'
                    : 'border-white/[0.08] bg-surface text-neutral-400 hover:border-white/[0.16] hover:text-neutral-200'
                }`}
              >
                <span className="block font-medium">{v.vibeLabel}</span>
                <span className="mt-0.5 block text-xs tabular-nums text-neutral-400">
                  {formatLocalDate(locale, timeZone, new Date(v.createdAt))}
                </span>
                {v.isCurrent && (
                  <span className={`${APP_BADGE} mt-1.5 border-sand-200/30 bg-sand-200/10 text-sand-200`}>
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
        <div className={`${APP_CARD} mt-10 text-center`}>
          <h2 className="text-sm font-medium text-neutral-200">
            {labels.regenerateTitle}
          </h2>
          <Link
            href={`/${locale}/app/listings/${listingId}`}
            className={`${APP_BTN_PRIMARY} mt-4`}
          >
            {labels.regenerateButton}
          </Link>
        </div>
      )}
    </div>
  );
}

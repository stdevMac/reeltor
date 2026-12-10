'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { MarketingCampaignMeta } from '@/lib/marketing/campaign';
import { assetProxyUrl, marketingShareText } from '@/lib/marketing/share';

export interface ReadyAsset {
  aspect: string;
  url: string;
  key: string;
  /** 1-based slide index for multi-photo carousel packs; 0/undefined = hero. */
  slideIndex?: number;
}

export interface ReadyCopyPack {
  description: string;
  socialBlurb: string;
  emailTeaser: string;
}

export type ReadyPackageEvent =
  | 'asset_downloaded'
  | 'campaign_downloaded'
  | 'caption_copied'
  | 'copy_copied'
  | 'share_started'
  | 'variant_selected';

export function ReadyPackage({
  assets,
  caption,
  hashtags,
  copyPack,
  campaign,
  pending,
  labels,
  onCaptionChange,
  onEvent,
  onSaveCaption,
}: {
  assets: ReadyAsset[];
  caption: string;
  hashtags: string[];
  copyPack?: ReadyCopyPack;
  campaign?: MarketingCampaignMeta;
  pending?: boolean;
  onCaptionChange?(value: string): void;
  onEvent?(event: ReadyPackageEvent, metadata?: Record<string, unknown>): void;
  onSaveCaption?(): Promise<boolean>;
  labels: {
    readyTitle: string;
    shareStory: string;
    shareCaption: string;
    downloadAll: string;
    downloadAsset: string;
    socialCaption: string;
    portalDescription: string;
    emailTeaser: string;
    copy: string;
    saveCaption: string;
    variants: string;
    whyThisWorks: string;
    saved: string;
    copied: string;
    carouselTitle?: string;
    carouselHint?: string;
    carouselSlide?: string;
  };
}) {
  const [selectedVariantId, setSelectedVariantId] = useState(
    campaign?.recommendedVariantId ?? null,
  );
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [savingCaption, setSavingCaption] = useState(false);
  const [captionSaved, setCaptionSaved] = useState(false);
  const feedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const captionId = useId();
  const assetDownloadLabel = (aspect: string) =>
    labels.downloadAsset.replace('__ASPECT__', aspect);
  useEffect(() => {
    setSelectedVariantId(campaign?.recommendedVariantId ?? null);
  }, [campaign]);
  useEffect(
    () => () => {
      if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
    },
    [],
  );
  const selectedVariant =
    campaign?.variants.find((variant) => variant.id === selectedVariantId) ??
    campaign?.variants[0] ??
    null;
  const isRecommendedVariant =
    !selectedVariant || selectedVariant.id === campaign?.recommendedVariantId;
  const activeVariantId = selectedVariant?.id ?? 'legacy';
  const activeAssets = selectedVariant
    ? selectedVariant.assets.map((asset) => ({
        aspect: asset.aspect,
        key: asset.key,
        url: asset.signedUrl ?? assetProxyUrl(asset.key),
        slideIndex: asset.slideIndex,
      }))
    : assets;
  const carouselSlides = activeAssets
    .filter((a) => typeof a.slideIndex === 'number' && a.slideIndex > 0)
    .sort((a, b) => (a.slideIndex ?? 0) - (b.slideIndex ?? 0));
  const activeCaption =
    selectedVariant && !isRecommendedVariant ? selectedVariant.caption : caption;
  const activeHashtags = selectedVariant?.hashtags ?? hashtags;
  const activeCopyPack = selectedVariant?.copyPack ?? copyPack;
  const shareText = marketingShareText(activeCaption, activeHashtags);
  const storyAsset =
    activeAssets.find((a) => a.aspect === '9x16') ??
    activeAssets.find((a) => a.aspect === '1x1') ??
    activeAssets[0];
  const feedAsset =
    activeAssets.find((a) => a.aspect === '1x1') ??
    activeAssets.find((a) => a.aspect === '4x5') ??
    activeAssets[0];

  const shareWasCancelled = (err: unknown) =>
    err instanceof DOMException && err.name === 'AbortError';

  async function shareWithImage(asset: ReadyAsset | undefined, text: string) {
    onEvent?.('share_started', {
      aspect: asset?.aspect,
      withImage: Boolean(asset),
      variantId: activeVariantId,
    });
    if (!asset) {
      window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank');
      return;
    }
    try {
      const blob = await (await fetch(asset.url)).blob();
      const file = new File([blob], `reeltor-${asset.aspect}.png`, {
        type: blob.type || 'image/png',
      });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], text });
        return;
      }
    } catch (err) {
      if (shareWasCancelled(err)) return;
    }
    if (navigator.share) {
      try {
        await navigator.share({ text });
        return;
      } catch (err) {
        if (!shareWasCancelled(err)) {
          window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank');
        }
        return;
      }
    }
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank');
  }

  function copyValue(
    text: string,
    event: ReadyPackageEvent,
    metadata: Record<string, unknown>,
    field: string,
  ) {
    void navigator.clipboard?.writeText(text);
    onEvent?.(event, metadata);
    setCopiedField(field);
    if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
    feedbackTimer.current = setTimeout(() => setCopiedField(null), 1500);
  }

  async function handleSaveCaption() {
    if (!onSaveCaption || savingCaption) return;
    setSavingCaption(true);
    try {
      const ok = await onSaveCaption();
      if (ok) {
        setCaptionSaved(true);
        if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
        feedbackTimer.current = setTimeout(() => setCaptionSaved(false), 1500);
      }
    } finally {
      setSavingCaption(false);
    }
  }

  function downloadAll() {
    for (const asset of activeAssets) {
      const a = document.createElement('a');
      a.href = asset.url;
      a.download = `reeltor-${asset.aspect}.png`;
      a.click();
    }
    onEvent?.('asset_downloaded', {
      aspects: activeAssets.map((asset) => asset.aspect),
      count: activeAssets.length,
      surface: 'bulk',
      variantId: activeVariantId,
    });
    onEvent?.('campaign_downloaded', {
      aspects: activeAssets.map((asset) => asset.aspect),
      count: activeAssets.length,
      variantId: activeVariantId,
    });
  }

  return (
    <section className="space-y-5 rounded-xl border border-sand-200/20 bg-sand-200/[0.04] p-4 sm:p-5">
      <h2 className="font-display text-lg font-semibold text-neutral-50">
        {labels.readyTitle}
      </h2>

      {campaign && (
        <div className="space-y-3">
          <div
            role="tablist"
            aria-label={labels.variants}
            className="flex flex-wrap gap-2"
          >
            {campaign.variants.map((variant) => {
              const selected = selectedVariant?.id === variant.id;
              return (
                <button
                  key={variant.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => {
                    setSelectedVariantId(variant.id);
                    onEvent?.('variant_selected', {
                      variantId: variant.id,
                      recommended:
                        variant.id === campaign.recommendedVariantId,
                      visualStyle: variant.visualStyle,
                      angle: variant.angle,
                    });
                  }}
                  className={`rounded-lg border px-3 py-2 text-sm font-medium transition ${
                    selected
                      ? 'border-sand-200 bg-sand-200 text-neutral-950'
                      : 'border-white/10 text-neutral-300 hover:border-white/25 hover:text-neutral-100'
                  }`}
                >
                  {variant.label}
                </button>
              );
            })}
          </div>
          {selectedVariant && (
            <div className="rounded-lg border border-white/10 bg-white/[0.03] p-3">
              <p className="text-xs font-medium uppercase tracking-wide text-neutral-500">
                {labels.whyThisWorks}
              </p>
              <p className="mt-1 text-sm leading-5 text-neutral-300">
                {selectedVariant.recommendationReason}
              </p>
              <p className="mt-2 text-xs text-neutral-500">
                {selectedVariant.targetBuyer} · {selectedVariant.selectedPhotoRole}
              </p>
            </div>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-3">
        {storyAsset && (
          <a
            href={storyAsset.url}
            download={`reeltor-${storyAsset.aspect}.png`}
            aria-label={assetDownloadLabel(storyAsset.aspect)}
            className="block"
            onClick={() =>
              onEvent?.('asset_downloaded', {
                aspect: storyAsset.aspect,
                surface: 'preview',
                variantId: activeVariantId,
              })
            }
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={storyAsset.url}
              alt="9:16"
              className="h-52 rounded-lg border border-white/10 object-cover sm:h-64"
            />
          </a>
        )}
        {feedAsset && feedAsset.key !== storyAsset?.key && (
          <a
            href={feedAsset.url}
            download={`reeltor-${feedAsset.aspect}.png`}
            aria-label={assetDownloadLabel(feedAsset.aspect)}
            className="block"
            onClick={() =>
              onEvent?.('asset_downloaded', {
                aspect: feedAsset.aspect,
                surface: 'preview',
                variantId: activeVariantId,
              })
            }
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={feedAsset.url}
              alt="1:1"
              className="h-40 w-40 rounded-lg border border-white/10 object-cover"
            />
          </a>
        )}
      </div>

      {carouselSlides.length > 0 && (
        <div className="space-y-2">
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-neutral-500">
              {labels.carouselTitle ?? 'Carousel'}
            </p>
            <p className="mt-1 text-sm text-neutral-400">
              {labels.carouselHint ??
                'Post all slides in order. Carousels outperform single images for listings.'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {carouselSlides.map((slide) => (
              <a
                key={slide.key}
                href={slide.url}
                download={`reeltor-slide-${slide.slideIndex}.png`}
                className="block"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={slide.url}
                  alt={
                    (labels.carouselSlide ?? 'Slide {index}').replace(
                      '{index}',
                      String(slide.slideIndex),
                    )
                  }
                  className="h-28 w-28 rounded-lg border border-white/10 object-cover"
                />
              </a>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="rounded-md bg-sand-200 px-4 py-2.5 text-sm font-medium text-neutral-950 transition hover:bg-sand-100 disabled:opacity-50"
          disabled={pending}
          onClick={() => void shareWithImage(storyAsset, shareText)}
        >
          {labels.shareStory}
        </button>
        <button
          type="button"
          className="rounded-md border border-white/15 px-4 py-2.5 text-sm text-neutral-100 transition hover:bg-white/[0.05] disabled:opacity-50"
          disabled={pending}
          onClick={() => void shareWithImage(undefined, shareText)}
        >
          {labels.shareCaption}
        </button>
        <button
          type="button"
          className="rounded-md border border-white/15 px-4 py-2.5 text-sm text-neutral-200 transition hover:bg-white/[0.05]"
          onClick={downloadAll}
        >
          {labels.downloadAll}
        </button>
      </div>

      <div className="space-y-2">
        <label
          htmlFor={captionId}
          className="text-xs font-medium uppercase tracking-wide text-neutral-400"
        >
          {labels.socialCaption}
        </label>
        <textarea
          id={captionId}
          className="w-full rounded-md border border-white/10 bg-neutral-950/50 p-3 text-sm leading-6 text-neutral-100 outline-none focus:border-sand-200/50"
          rows={4}
          value={activeCaption}
          readOnly={!onCaptionChange || !isRecommendedVariant}
          onChange={(e) => onCaptionChange?.(e.target.value)}
        />
        {activeHashtags.length > 0 && (
          <p className="text-sm text-sand-200/90">{activeHashtags.join(' ')}</p>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-neutral-200"
            onClick={() =>
              copyValue(
                shareText,
                'caption_copied',
                { surface: 'caption', variantId: activeVariantId },
                'caption',
              )
            }
          >
            {copiedField === 'caption' ? labels.copied : labels.copy}
          </button>
          {onSaveCaption && isRecommendedVariant && (
            <button
              type="button"
              className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-neutral-200 disabled:opacity-50"
              disabled={pending || savingCaption}
              onClick={() => void handleSaveCaption()}
            >
              {captionSaved ? labels.saved : labels.saveCaption}
            </button>
          )}
        </div>
      </div>

      {activeCopyPack && (
        <div className="grid gap-3 sm:grid-cols-2">
          <CopyBlock
            title={labels.portalDescription}
            text={activeCopyPack.description}
            copyLabel={labels.copy}
            copiedLabel={labels.copied}
            copied={copiedField === 'description'}
            onCopy={() =>
              copyValue(
                activeCopyPack.description,
                'copy_copied',
                { field: 'description', variantId: activeVariantId },
                'description',
              )
            }
          />
          <CopyBlock
            title={labels.emailTeaser}
            text={activeCopyPack.emailTeaser}
            copyLabel={labels.copy}
            copiedLabel={labels.copied}
            copied={copiedField === 'emailTeaser'}
            onCopy={() =>
              copyValue(
                activeCopyPack.emailTeaser,
                'copy_copied',
                { field: 'emailTeaser', variantId: activeVariantId },
                'emailTeaser',
              )
            }
          />
        </div>
      )}
    </section>
  );
}

function CopyBlock({
  title,
  text,
  copyLabel,
  copiedLabel,
  copied,
  onCopy,
}: {
  title: string;
  text: string;
  copyLabel: string;
  copiedLabel: string;
  copied: boolean;
  onCopy(): void;
}) {
  if (!text.trim()) return null;
  return (
    <div className="space-y-2 rounded-lg border border-white/[0.06] bg-white/[0.02] p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium uppercase tracking-wide text-neutral-400">
          {title}
        </span>
        <button
          type="button"
          className="rounded border border-white/10 px-2 py-0.5 text-[11px] text-neutral-300"
          onClick={onCopy}
        >
          {copied ? copiedLabel : copyLabel}
        </button>
      </div>
      <p className="text-sm leading-relaxed text-neutral-200">{text}</p>
    </div>
  );
}

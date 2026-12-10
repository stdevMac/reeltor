'use client';

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useTransition,
} from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useInstanceConfig } from '@/components/instance-provider';
import {
  QUICK_COMMANDS,
  MANUAL_TEMPLATES,
  isListingTemplate,
  type MarketingTemplate,
} from '@/lib/marketing/model';
import type { MarketingCampaignMeta } from '@/lib/marketing/campaign';
import type {
  MarketingOpportunity,
  MarketingOpportunityReasonKey,
} from '@/lib/marketing/opportunities';
import { assetProxyUrl } from '@/lib/marketing/share';
import type { SamplePreview } from '@/lib/sample-preview';
import {
  dismissMarketingOpportunityAction,
  quickPostAction,
  recordMarketingPostEventAction,
  updateMarketingPostCaptionAction,
  type GenerateResult,
} from '../_actions';
import { studioErrorSupport, type StudioErrorCode } from './error-support';
import { progressStepIndex } from './generation-progress';
import { PostActions } from './post-actions';
import {
  ReadyPackage,
  type ReadyCopyPack,
  type ReadyPackageEvent,
} from './ready-package';
import { formatLocalDate, formatLocalDateTime } from '@/lib/day-range';

export type PostReadyListing = {
  id: string;
  label: string;
  isSample?: boolean;
  photos: Array<{ id: string; url: string; isTouchedUp: boolean }>;
};

export type PostReadyPost = {
  id: string;
  template: string;
  status: string;
  caption: string;
  hashtags: string[];
  createdAt: string;
  scheduledAt: string | null;
  publishedAt: string | null;
  copyPack?: ReadyCopyPack;
  campaign?: MarketingCampaignMeta;
  assets: Array<{
    aspect: string;
    url: string;
    key: string;
  }>;
  listingSnapshot: unknown;
};

type Success = Extract<GenerateResult, { ok: true }>;

function snapshotLabel(snapshot: unknown): string {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    return '';
  }
  const record = snapshot as Record<string, unknown>;
  const label = record.label ?? record.addressPublic ?? record.neighborhood;
  return typeof label === 'string' ? label : '';
}

function resultFromPost(post: PostReadyPost) {
  return {
    postId: post.id,
    status: post.status,
    scheduledAt: post.scheduledAt,
    caption: post.caption,
    hashtags: post.hashtags,
    copyPack: post.copyPack,
    campaign: post.campaign,
    assets: post.assets.map((a) => ({
      aspect: a.aspect,
      key: a.key,
      url: a.url,
    })),
  };
}

function normalizedSearch(value: string): string {
  return value
    .toLocaleLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

export function PostReady({
  listings,
  posts = [],
  opportunities = [],
  postCredits = 0,
  touchupCredits = 0,
  locale = 'en',
  timeZone = 'UTC',
  initialListingId,
  initialPostId,
  initialTemplate,
  samplePreview,
}: {
  listings: PostReadyListing[];
  posts?: PostReadyPost[];
  opportunities?: MarketingOpportunity[];
  postCredits?: number;
  touchupCredits?: number;
  locale?: string;
  timeZone?: string;
  initialListingId?: string;
  initialPostId?: string;
  initialTemplate?: MarketingTemplate;
  samplePreview?: SamplePreview | null;
}) {
  const t = useTranslations('marketingTab');
  const { productName } = useInstanceConfig();
  const brand = productName || 'Realtor';
  const router = useRouter();
  const activeListings = useMemo(
    () => listings.filter((listing) => !listing.isSample),
    [listings],
  );
  const activeListingIds = useMemo(
    () => new Set(activeListings.map((listing) => listing.id)),
    [activeListings],
  );
  const listingSearchId = useId();
  const studioRegionRef = useRef<HTMLElement>(null);
  const resultSectionRef = useRef<HTMLElement>(null);
  const deepLinkScrollDone = useRef(false);
  const [listingId, setListingId] = useState(
    initialListingId && activeListingIds.has(initialListingId)
      ? initialListingId
      : (activeListings[0]?.id ?? ''),
  );
  const [command, setCommand] = useState<MarketingTemplate>(
    initialTemplate && MANUAL_TEMPLATES.includes(initialTemplate)
      ? initialTemplate
      : 'just_listed',
  );
  const [openHouseWhen, setOpenHouseWhen] = useState('');
  const [oldPrice, setOldPrice] = useState('');
  const [listingQuery, setListingQuery] = useState('');
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const [activeOptionIndex, setActiveOptionIndex] = useState(0);
  const [showBrandStudio, setShowBrandStudio] = useState(false);
  const [usePremiumImageTreatment, setUsePremiumImageTreatment] =
    useState(false);
  // Unmatched ?post= must not silently substitute the newest post (Q8).
  const deepLinkMiss = Boolean(
    initialPostId && !posts.some((post) => post.id === initialPostId),
  );
  const [result, setResult] = useState<{
    postId: string;
    status: string;
    scheduledAt: string | null;
    caption: string;
    hashtags: string[];
    copyPack?: ReadyCopyPack;
    campaign?: MarketingCampaignMeta;
    assets: Array<{ aspect: string; key: string; url: string }>;
  } | null>(() => {
    if (initialPostId) {
      const match = posts.find((post) => post.id === initialPostId);
      return match ? resultFromPost(match) : null;
    }
    const newest = posts[0];
    return newest ? resultFromPost(newest) : null;
  });
  const [caption, setCaption] = useState(result?.caption ?? '');
  const [error, setError] = useState<{
    code: StudioErrorCode;
    source: 'generate' | 'manage';
  } | null>(null);
  const [dismissedOpportunityIds, setDismissedOpportunityIds] = useState<
    string[]
  >([]);
  const [pending, startTransition] = useTransition();
  const requestIdRef = useRef<string | null>(null);
  const [generatedFlash, setGeneratedFlash] = useState(false);
  const generatedFlashTimer = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );

  useEffect(
    () => () => {
      if (generatedFlashTimer.current) clearTimeout(generatedFlashTimer.current);
    },
    [],
  );

  const selectedListing = useMemo(
    () => activeListings.find((l) => l.id === listingId),
    [activeListings, listingId],
  );
  const selectedPhoto =
    selectedListing?.photos.find((photo) => photo.isTouchedUp) ??
    selectedListing?.photos[0];
  const hasExistingAiPhoto =
    selectedListing?.photos.some((photo) => photo.isTouchedUp) ?? false;
  const filteredListings = useMemo(() => {
    const query = normalizedSearch(listingQuery.trim());
    const matches = query
      ? activeListings.filter((listing) =>
          normalizedSearch(listing.label).includes(query),
        )
      : activeListings;
    const ordered = query
      ? matches
      : [
          ...matches.filter((listing) => listing.id === listingId),
          ...matches.filter((listing) => listing.id !== listingId),
        ];
    return ordered.slice(0, 10);
  }, [activeListings, listingId, listingQuery]);
  const settingsHref = `/${locale}/app/settings?tab=integrations`;
  const formatDate = useCallback(
    (iso: string) =>
      formatLocalDate(locale, timeZone, new Date(iso), { dateStyle: 'medium' }),
    [locale, timeZone],
  );
  const formatDateTime = useCallback(
    (iso: string) => formatLocalDateTime(locale, timeZone, new Date(iso)),
    [locale, timeZone],
  );
  const outOfCredits = postCredits <= 0;
  const needsOpenHouse = command === 'open_house' && !openHouseWhen.trim();
  const noPhotos = !selectedListing?.photos.length;
  const canUsePremiumImageTreatment =
    !noPhotos && !hasExistingAiPhoto && touchupCredits > 0;
  const imageTreatmentNote = hasExistingAiPhoto
    ? t('imageTreatment.existing', { brand })
    : noPhotos
      ? t('imageTreatment.noPhotos')
      : touchupCredits > 0
        ? t('imageTreatment.description', { count: touchupCredits })
        : t('imageTreatment.noCredits', { brand });
  const isBrandTemplate = command === 'brand_card';
  const cannotGenerate =
    pending ||
    outOfCredits ||
    needsOpenHouse ||
    (!isBrandTemplate && (!listingId || noPhotos));
  const visibleOpportunities = opportunities.filter(
    (opportunity) =>
      !dismissedOpportunityIds.includes(opportunity.id) &&
      (!opportunity.listingId || activeListingIds.has(opportunity.listingId)),
  );
  const primaryOpportunity = visibleOpportunities[0] ?? null;
  const secondaryOpportunities = visibleOpportunities.slice(1, 4);

  useEffect(() => {
    if (initialListingId && activeListingIds.has(initialListingId)) {
      setListingId(initialListingId);
    }
  }, [activeListingIds, initialListingId]);

  // The ?post= deep link opens the package as the active result, but that
  // section renders below the composer; bring it into view once on arrival.
  // Only mark the scroll done when it actually fires so a late-matched result
  // can still scroll (and unmatched deep links never set the flag).
  useEffect(() => {
    if (deepLinkScrollDone.current) return;
    if (initialPostId && result?.postId === initialPostId) {
      resultSectionRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      });
      deepLinkScrollDone.current = true;
    }
  }, [initialPostId, result]);

  useEffect(() => {
    if (listingId && activeListingIds.has(listingId)) return;
    setListingId(activeListings[0]?.id ?? '');
  }, [activeListingIds, activeListings, listingId]);

  useEffect(() => {
    if (initialTemplate && MANUAL_TEMPLATES.includes(initialTemplate)) {
      setCommand(initialTemplate);
    }
  }, [initialTemplate]);

  useEffect(() => {
    if (!canUsePremiumImageTreatment) {
      setUsePremiumImageTreatment(false);
    }
  }, [canUsePremiumImageTreatment]);

  useEffect(() => {
    if (showBrandStudio) studioRegionRef.current?.focus();
  }, [showBrandStudio]);

  useEffect(() => {
    setActiveOptionIndex(0);
  }, [listingQuery]);

  function openBrandStudio() {
    setCommand('brand_card');
    setShowBrandStudio(true);
  }

  function applySuccess(res: Success) {
    const next = {
      postId: res.postId,
      status: 'ready',
      scheduledAt: null,
      caption: res.caption,
      hashtags: res.hashtags,
      copyPack: res.copyPack,
      campaign: res.campaign,
      assets: res.assets.map((a) => ({
        aspect: a.aspect,
        key: a.key,
        url: assetProxyUrl(a.key),
      })),
    };
    setResult(next);
    setCaption(res.caption);
    setGeneratedFlash(true);
    if (generatedFlashTimer.current) clearTimeout(generatedFlashTimer.current);
    generatedFlashTimer.current = setTimeout(
      () => setGeneratedFlash(false),
      4000,
    );
  }

  function canPrepareOpportunity(opportunity: MarketingOpportunity): boolean {
    if (opportunity.recommendedTemplate === 'brand_card') return true;
    return (
      !!opportunity.listingId &&
      activeListingIds.has(opportunity.listingId) &&
      isListingTemplate(opportunity.recommendedTemplate)
    );
  }

  function prepareOpportunity(opportunity: MarketingOpportunity) {
    setError(null);
    if (!canPrepareOpportunity(opportunity)) return;
    const nextCommand = opportunity.recommendedTemplate;
    if (opportunity.listingId) {
      setListingId(opportunity.listingId);
    }
    setCommand(nextCommand);
    setOpenHouseWhen(
      nextCommand === 'open_house'
        ? (opportunity.recommendedInputs.openHouseWhen ?? '')
        : '',
    );
    setOldPrice(
      nextCommand === 'price_improved'
        ? (opportunity.recommendedInputs.oldPrice ?? '')
        : '',
    );
    setListingQuery('');
    setIsPickerOpen(false);
    setResult(null);
    setCaption('');
  }

  function dismissOpportunity(opportunity: MarketingOpportunity) {
    setDismissedOpportunityIds((ids) =>
      ids.includes(opportunity.id) ? ids : [...ids, opportunity.id],
    );
    void dismissMarketingOpportunityAction({
      listingId: opportunity.listingId,
      opportunityType: opportunity.type,
    }).then((res) => {
      if (!res.ok) {
        setDismissedOpportunityIds((ids) =>
          ids.filter((id) => id !== opportunity.id),
        );
        setError({ code: res.error, source: 'manage' });
        return;
      }
      router.refresh();
    });
  }

  function pickListing(nextListingId: string) {
    setListingId(nextListingId);
    setListingQuery('');
    setIsPickerOpen(false);
    setError(null);
  }

  const runGenerate = useCallback(
    (options?: { retry?: boolean }) => {
      setError(null);
      // Same requestId on Retry so the action dedupes (requestId-idempotent);
      // fresh UUID for a new attempt so changed inputs never collide.
      const requestId =
        options?.retry && requestIdRef.current
          ? requestIdRef.current
          : crypto.randomUUID();
      requestIdRef.current = requestId;

      const templateInputs: Record<string, string> = {};
      if (command === 'open_house' && openHouseWhen.trim()) {
        templateInputs.openHouseWhen = openHouseWhen.trim();
      }
      if (command === 'price_improved' && oldPrice.trim()) {
        templateInputs.oldPrice = oldPrice.trim();
      }

      startTransition(async () => {
        const actionInput: {
          requestId: string;
          listingId?: string;
          template: MarketingTemplate;
          templateInputs: Record<string, string>;
          imageTreatment?: { mode: 'apply'; preset: 'marketing_warm' };
        } = {
          requestId,
          template: command,
          templateInputs,
        };
        if (isListingTemplate(command)) {
          actionInput.listingId = listingId;
        }
        if (usePremiumImageTreatment && canUsePremiumImageTreatment) {
          actionInput.imageTreatment = {
            mode: 'apply',
            preset: 'marketing_warm',
          };
        }
        let res: GenerateResult;
        try {
          res = await quickPostAction(actionInput);
        } catch {
          // Keep requestIdRef.current — the server may have committed; Retry must
          // replay the same id so the unique index dedupes instead of re-charging.
          setError({ code: 'network', source: 'generate' });
          return;
        }
        if (!res.ok) {
          setError({ code: res.error, source: 'generate' });
          return;
        }
        requestIdRef.current = null;
        applySuccess(res);
        router.refresh();
      });
    },
    [
      command,
      canUsePremiumImageTreatment,
      listingId,
      oldPrice,
      openHouseWhen,
      router,
      usePremiumImageTreatment,
    ],
  );

  function onGenerate() {
    runGenerate();
  }

  function loadPost(post: PostReadyPost) {
    const loaded = resultFromPost(post);
    setResult(loaded);
    setCaption(loaded.caption);
    setError(null);
  }

  async function onSaveCaption(): Promise<boolean> {
    if (!result) return false;
    const res = await updateMarketingPostCaptionAction({
      postId: result.postId,
      caption,
      hashtags: result.hashtags,
    });
    if (!res.ok) {
      setError({ code: res.error, source: 'manage' });
      return false;
    }
    return true;
  }

  function onPackageEvent(
    event: ReadyPackageEvent,
    metadata?: Record<string, unknown>,
  ) {
    if (!result) return;
    void recordMarketingPostEventAction({
      postId: result.postId,
      event,
      metadata,
    });
  }

  const listboxId = `${listingSearchId}-listbox`;
  const optionId = (index: number) => `${listingSearchId}-option-${index}`;
  const pickerVisible = isPickerOpen || Boolean(listingQuery);

  function onPickerKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      setIsPickerOpen(false);
      setListingQuery('');
      return;
    }
    if (!pickerVisible || filteredListings.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveOptionIndex((index) =>
        Math.min(index + 1, filteredListings.length - 1),
      );
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveOptionIndex((index) => Math.max(index - 1, 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const active = filteredListings[activeOptionIndex];
      if (active) pickListing(active.id);
    }
  }

  if (activeListings.length === 0) {
    if (samplePreview && !showBrandStudio) {
      return (
        <section className="overflow-hidden rounded-xl border border-sand-200/20 bg-sand-200/[0.045] shadow-sm shadow-black/20 sm:grid sm:grid-cols-[minmax(0,0.9fr)_minmax(280px,1.1fr)]">
          <div className="relative min-h-[240px] overflow-hidden bg-neutral-900 sm:min-h-[360px]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={samplePreview.coverUrl}
              alt=""
              className="absolute inset-0 h-full w-full object-cover"
            />
            <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-neutral-950 via-neutral-950/75 to-transparent px-5 pb-5 pt-16">
              <p className="text-xs font-medium uppercase tracking-[0.15em] text-sand-100">
                {samplePreview.title}
              </p>
              <p className="mt-1 text-sm text-neutral-200">{samplePreview.address}</p>
            </div>
          </div>
          <div className="flex flex-col items-start justify-center p-6 sm:p-8">
            <span className="rounded-full border border-sand-200/30 px-3 py-1 font-mono text-[10px] uppercase tracking-[0.14em] text-sand-100">
              {t('samplePreview.badge')}
            </span>
            <h2 className="mt-5 max-w-md font-display text-2xl font-semibold tracking-tight text-neutral-50">
              {t('samplePreview.title')}
            </h2>
            <p className="mt-3 max-w-md text-sm leading-6 text-neutral-300">
              {t('samplePreview.body')}
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-3">
              <Link
                href={`/${locale}/app/listings/new`}
                className="inline-flex rounded-lg bg-sand-200 px-5 py-2.5 text-sm font-semibold text-neutral-950 transition hover:bg-sand-100 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-200/70 focus-visible:ring-offset-2 focus-visible:ring-offset-neutral-950"
              >
                {t('samplePreview.cta')}
              </Link>
              <button
                type="button"
                onClick={openBrandStudio}
                className="rounded-lg border border-white/10 px-4 py-2.5 text-sm font-medium text-neutral-300 transition hover:border-white/25 hover:text-neutral-50 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-200/60"
              >
                {t('samplePreview.brandCta')}
              </button>
            </div>
          </div>
        </section>
      );
    }
    if (visibleOpportunities.length === 0 && !showBrandStudio) return (
      <div className="rounded-xl border border-white/10 bg-white/[0.02] px-6 py-10 text-center">
        <h2 className="font-display text-xl font-semibold text-neutral-50">
          {t('emptyNoListings.title')}
        </h2>
        <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-neutral-400">
          {t('emptyNoListings.body')}
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link
            href={`/${locale}/app/listings/new`}
            className="inline-flex rounded-lg bg-sand-200 px-5 py-2.5 text-sm font-semibold text-neutral-950 transition hover:bg-sand-100 active:scale-[0.98]"
          >
            {t('emptyNoListings.cta')}
          </Link>
          <button
            type="button"
            onClick={openBrandStudio}
            className="rounded-lg border border-white/10 px-4 py-2.5 text-sm font-medium text-neutral-300 transition hover:border-white/25 hover:text-neutral-50 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-200/60"
          >
            {t('emptyNoListings.brandCta')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {deepLinkMiss && (
        <p
          role="status"
          className="rounded-lg border border-amber-200/25 bg-amber-200/[0.07] px-3 py-2 text-sm text-amber-100"
        >
          {t('notices.postNotFound')}
        </p>
      )}
      {primaryOpportunity && (
        <section className="space-y-4">
          <div className="space-y-1">
            <p className="text-xs font-medium uppercase tracking-wide text-neutral-500">
              {t('opportunitiesHeading')}
            </p>
            <h2 className="font-display text-xl font-semibold text-neutral-50">
              {t('recommendations.title')}
            </h2>
            <p className="max-w-2xl text-sm leading-5 text-neutral-400">
              {t('recommendations.subtitle', { brand })}
            </p>
          </div>

          <article className="rounded-xl border border-sand-200/25 bg-sand-200/[0.06] p-4 shadow-sm shadow-black/20">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="truncate text-base font-semibold text-neutral-50">
                    {primaryOpportunity.listingLabel ?? t('modeBrand')}
                  </p>
                  <span className="rounded-full border border-sand-200/30 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.14em] text-sand-100">
                    {templateLabelsForOpportunity(
                      t,
                      primaryOpportunity.recommendedTemplate,
                    )}
                  </span>
                </div>
                <p className="text-sm leading-5 text-neutral-300">
                  {opportunityReasonLabel(t, primaryOpportunity.reasonKey)}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => dismissOpportunity(primaryOpportunity)}
                  className="rounded-lg border border-white/10 px-4 py-2.5 text-sm font-semibold text-neutral-300 transition hover:border-white/25 hover:text-neutral-100 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {t('dismissOpportunity')}
                </button>
                <button
                  type="button"
                  disabled={
                    pending ||
                    outOfCredits ||
                    !canPrepareOpportunity(primaryOpportunity)
                  }
                  onClick={() => prepareOpportunity(primaryOpportunity)}
                  className="rounded-lg bg-sand-200 px-4 py-2.5 text-sm font-semibold text-neutral-950 transition hover:bg-sand-100 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {t('prepareOpportunity')}
                </button>
              </div>
            </div>
          </article>

          {secondaryOpportunities.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-sm font-medium text-neutral-300">
                {t('recommendations.secondaryTitle')}
              </h3>
              <div className="grid gap-3 lg:grid-cols-2">
                {secondaryOpportunities.map((opportunity) => (
                  <article
                    key={opportunity.id}
                    className="rounded-xl border border-white/10 bg-white/[0.025] p-4"
                  >
                    {/* Wraps so a long template label drops under the title
                        on phones instead of squeezing it to "Palermo Ho…". */}
                    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                      <div className="min-w-0 flex-1 basis-[12rem] space-y-1">
                        <p className="truncate text-sm font-semibold text-neutral-50">
                          {opportunity.listingLabel ?? t('modeBrand')}
                        </p>
                        <p className="text-sm leading-5 text-neutral-300">
                          {opportunityReasonLabel(t, opportunity.reasonKey)}
                        </p>
                      </div>
                      <span className="shrink-0 rounded-full border border-white/10 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.14em] text-neutral-400">
                        {templateLabelsForOpportunity(
                          t,
                          opportunity.recommendedTemplate,
                        )}
                      </span>
                    </div>
                    <div className="mt-4 flex justify-end gap-2">
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => dismissOpportunity(opportunity)}
                        className="rounded-lg border border-white/10 px-4 py-2.5 text-sm font-semibold text-neutral-300 transition hover:border-white/25 hover:text-neutral-100 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {t('dismissOpportunity')}
                      </button>
                      <button
                        type="button"
                        disabled={
                          pending ||
                          outOfCredits ||
                          !canPrepareOpportunity(opportunity)
                        }
                        onClick={() => prepareOpportunity(opportunity)}
                        className="rounded-lg bg-white/10 px-4 py-2.5 text-sm font-semibold text-neutral-100 transition hover:bg-white/[0.14] disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {t('prepareOpportunity')}
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      <section
        ref={studioRegionRef}
        role="region"
        aria-label={t('studioRegion')}
        tabIndex={-1}
        className="overflow-hidden rounded-xl border border-white/10 bg-white/[0.02] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-200/60"
      >
        <div className="grid gap-0 xl:grid-cols-[minmax(0,1.1fr)_minmax(340px,0.9fr)]">
          <div className="space-y-4 p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-display text-lg font-semibold text-neutral-50">
                {visibleOpportunities.length > 0 ? t('manualHeading') : t('newPost')}
              </h2>
              <span className="rounded-full border border-white/10 px-3 py-1 font-mono text-[11px] uppercase text-neutral-400">
                {t('listingCount', { count: activeListings.length })}
              </span>
            </div>

            {isBrandTemplate ? (
              <p className="rounded-lg border border-white/[0.07] bg-neutral-950/45 px-4 py-3 text-sm text-neutral-300">
                {t('modeBrand')}
              </p>
            ) : (
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_220px]">
              <div className="relative space-y-2">
                <label
                  htmlFor={listingSearchId}
                  className="block text-sm font-medium text-neutral-300"
                >
                  {t('listingSearch')}
                </label>
                <input
                  id={listingSearchId}
                  type="search"
                  role="combobox"
                  aria-expanded={pickerVisible}
                  aria-controls={listboxId}
                  aria-autocomplete="list"
                  aria-activedescendant={
                    pickerVisible && filteredListings[activeOptionIndex]
                      ? optionId(activeOptionIndex)
                      : undefined
                  }
                  value={listingQuery}
                  disabled={activeListings.length === 0 || pending}
                  placeholder={selectedListing?.label ?? t('listingSearchPlaceholder')}
                  onFocus={() => setIsPickerOpen(true)}
                  onBlur={() => setIsPickerOpen(false)}
                  onKeyDown={onPickerKeyDown}
                  onChange={(event) => {
                    setListingQuery(event.target.value);
                    setIsPickerOpen(true);
                  }}
                  className="h-11 w-full rounded-lg border border-white/10 bg-neutral-950/80 px-3 text-sm text-neutral-100 outline-none transition placeholder:text-neutral-500 focus:border-sand-200/60"
                />
                {pickerVisible && (
                  <div
                    id={listboxId}
                    role="listbox"
                    aria-label={t('pickListing')}
                    className="absolute z-20 mt-2 max-h-[min(20rem,60vh)] w-full overflow-y-auto rounded-lg border border-white/10 bg-neutral-950/95 p-1 shadow-2xl shadow-black/40"
                  >
                    {filteredListings.length > 0 ? (
                      filteredListings.map((listing, index) => {
                        const thumb =
                          listing.photos.find((photo) => photo.isTouchedUp) ??
                          listing.photos[0];
                        return (
                          <button
                            key={listing.id}
                            id={optionId(index)}
                            type="button"
                            role="option"
                            aria-selected={listing.id === listingId}
                            onMouseDown={(event) => event.preventDefault()}
                            onMouseEnter={() => setActiveOptionIndex(index)}
                            onClick={() => pickListing(listing.id)}
                            className={`flex w-full items-center gap-3 rounded-md px-2.5 py-2 text-left transition ${
                              listing.id === listingId
                                ? 'bg-sand-200/12 text-neutral-50'
                                : 'text-neutral-200 hover:bg-white/[0.05]'
                            } ${
                              index === activeOptionIndex
                                ? 'ring-1 ring-inset ring-sand-200/50'
                                : ''
                            }`}
                          >
                            {thumb ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={thumb.url}
                                alt={listing.label}
                                className="h-10 w-12 shrink-0 rounded object-cover"
                              />
                            ) : (
                              <span className="h-10 w-12 shrink-0 rounded bg-neutral-900" />
                            )}
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-medium">
                                {listing.label}
                              </span>
                              <span className="text-xs text-neutral-500">
                                {listing.photos.some((photo) => photo.isTouchedUp)
                                  ? t('listingHasAiPhoto')
                                  : listing.photos.length > 0
                                    ? t('heroPhoto')
                                    : t('listingNoPhotos')}
                              </span>
                            </span>
                          </button>
                        );
                      })
                    ) : (
                      <p className="px-3 py-4 text-sm text-neutral-500">
                        {t('noListingMatch')}
                      </p>
                    )}
                  </div>
                )}
              </div>

              <div className="flex min-h-[92px] items-center gap-3 rounded-lg border border-white/[0.07] bg-neutral-950/45 p-2.5">
                {selectedPhoto ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={selectedPhoto.url}
                    alt={selectedListing?.label ?? t('selectedListing')}
                    className="h-16 w-20 shrink-0 rounded-md object-cover"
                  />
                ) : (
                  <span className="h-16 w-20 shrink-0 rounded-md bg-neutral-900" />
                )}
                <div className="min-w-0">
                  <p className="text-[11px] uppercase text-neutral-500">
                    {t('selectedListing')}
                  </p>
                  <p className="truncate text-sm font-semibold text-neutral-100">
                    {selectedListing?.label ?? t('pickListing')}
                  </p>
                  <p className="mt-1 text-xs text-neutral-500">
                    {selectedPhoto?.isTouchedUp
                      ? t('listingHasAiPhoto')
                      : noPhotos
                        ? t('listingNoPhotos')
                        : t('heroPhoto')}
                  </p>
                </div>
              </div>
            </div>
            )}
          </div>

          <div className="space-y-4 border-t border-white/[0.07] bg-neutral-950/35 p-4 sm:p-5 xl:border-l xl:border-t-0">
            <div className="flex flex-wrap gap-2">
              {MANUAL_TEMPLATES.map((key) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={command === key}
                  onClick={() => setCommand(key)}
                  className={`rounded-full px-4 py-2 text-sm font-medium transition ${
                    command === key
                      ? 'bg-sand-200 text-neutral-950'
                      : 'border border-white/10 text-neutral-300 hover:border-white/25 hover:text-neutral-100'
                  }`}
                >
                  {templateLabelsForOpportunity(t, key)}
                </button>
              ))}
            </div>

            {command === 'open_house' && (
              <label className="flex flex-col gap-1 text-sm text-neutral-300">
                {t('fields.openHouseWhen')}
                <input
                  type="datetime-local"
                  className="max-w-xs rounded-md border border-white/10 bg-neutral-950 px-3 py-2 text-neutral-100"
                  value={openHouseWhen}
                  onChange={(e) => setOpenHouseWhen(e.target.value)}
                />
              </label>
            )}

            {command === 'price_improved' && (
              <label className="flex flex-col gap-1 text-sm text-neutral-300">
                {t('fields.oldPrice')}
                <input
                  type="text"
                  className="max-w-xs rounded-md border border-white/10 bg-neutral-950 px-3 py-2 text-neutral-100"
                  placeholder={t('fields.oldPricePlaceholder')}
                  value={oldPrice}
                  onChange={(e) => setOldPrice(e.target.value)}
                />
              </label>
            )}

            {!isBrandTemplate && (
              <label
                className={`flex items-start gap-3 rounded-lg border p-3 transition ${
                  canUsePremiumImageTreatment
                    ? 'cursor-pointer border-white/10 bg-white/[0.025] hover:border-sand-200/35'
                    : 'border-white/[0.07] bg-neutral-950/30 opacity-70'
                }`}
              >
                <input
                  type="checkbox"
                  checked={usePremiumImageTreatment}
                  disabled={!canUsePremiumImageTreatment || pending}
                  onChange={(event) =>
                    setUsePremiumImageTreatment(event.target.checked)
                  }
                  className="mt-1 h-4 w-4 rounded border-white/20 bg-neutral-950 accent-sand-200"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-neutral-100">
                    {t('imageTreatment.label')}
                  </span>
                  <span className="mt-0.5 block text-xs leading-5 text-neutral-500">
                    {imageTreatmentNote}
                  </span>
                </span>
              </label>
            )}

            {pending && (
              <GenerationStatus
                steps={[
                  t('generationStatus.images'),
                  ...(usePremiumImageTreatment
                    ? [t('generationStatus.treatment')]
                    : []),
                  t('generationStatus.copy'),
                  t('generationStatus.render'),
                ]}
                stepDurationsSeconds={
                  usePremiumImageTreatment ? [3, 9, 22, 1] : [3, 22, 1]
                }
              />
            )}

            {!isBrandTemplate && noPhotos && listingId && (
              <p className="text-sm text-amber-200/90">{t('errors.no_photo')}</p>
            )}

            {outOfCredits ? (
              <div className="flex flex-wrap items-center gap-3">
                <p className="text-sm text-neutral-400">
                  {t('errors.insufficient_credits')}
                </p>
                <Link
                  href={settingsHref}
                  className="text-sm font-medium text-sand-200 underline"
                >
                  {t('billingLink')}
                </Link>
              </div>
            ) : (
              <button
                type="button"
                disabled={cannotGenerate}
                onClick={onGenerate}
                className="w-full rounded-lg bg-sand-200 px-4 py-3 text-sm font-semibold text-neutral-950 transition hover:bg-sand-100 disabled:cursor-not-allowed disabled:opacity-40 sm:w-auto sm:min-w-[240px]"
              >
                {pending ? t('generating') : t('createPost')}
              </button>
            )}

            {error &&
              (() => {
                const support = studioErrorSupport(error.code);
                const canRetry =
                  support.retryable && error.source === 'generate';
                return (
                  <div className="space-y-2" role="alert">
                    <p className="text-sm text-red-400">
                      {t(support.messageKey)}
                    </p>
                    {(canRetry || support.billing) && (
                      <div className="flex flex-wrap items-center gap-3">
                        {canRetry && (
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() => runGenerate({ retry: true })}
                            className="rounded-lg border border-white/15 px-4 py-2 text-sm font-medium text-neutral-100 transition hover:border-white/30 hover:text-neutral-50 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            {t('retry')}
                          </button>
                        )}
                        {support.billing && (
                          <Link
                            href={settingsHref}
                            className="text-sm font-medium text-sand-200 underline"
                          >
                            {t('billingLink')}
                          </Link>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}
          </div>
        </div>
      </section>

      {result && (
        <section ref={resultSectionRef} className="space-y-4">
          {generatedFlash && (
            <p
              role="status"
              className="rounded-lg border border-sand-200/25 bg-sand-200/[0.07] px-3 py-2 text-sm text-sand-100"
            >
              {t('notices.generated')}
            </p>
          )}
          <ReadyPackage
            assets={result.assets}
            caption={caption}
            hashtags={result.hashtags}
            copyPack={result.copyPack}
            campaign={result.campaign}
            pending={pending}
            onCaptionChange={setCaption}
            onEvent={onPackageEvent}
            onSaveCaption={onSaveCaption}
            labels={{
              readyTitle: t('readyTitle'),
              shareStory: t('shareStory'),
              shareCaption: t('shareCaption'),
              downloadAll: t('downloadAll'),
              downloadAsset: t('downloadAsset'),
              socialCaption: t('socialCaption'),
              portalDescription: t('portalDescription'),
              emailTeaser: t('emailTeaser'),
              copy: t('gallery.copy'),
              saveCaption: t('saveCaption'),
              variants: t('variants'),
              whyThisWorks: t('whyThisWorks'),
              saved: t('feedback.saved'),
              copied: t('feedback.copied'),
            }}
          />
          <PostActions
            postId={result.postId}
            status={result.status}
            scheduledAt={result.scheduledAt}
            disabled={pending}
            formatDateTime={formatDateTime}
            onError={(code) => setError({ code, source: 'manage' })}
            onScheduled={(scheduledAtIso) => {
              setResult(
                (prev) =>
                  prev && {
                    ...prev,
                    status: 'scheduled',
                    scheduledAt: scheduledAtIso,
                  },
              );
              router.refresh();
            }}
            onUnscheduled={() => {
              setResult(
                (prev) =>
                  prev && { ...prev, status: 'ready', scheduledAt: null },
              );
              router.refresh();
            }}
            onPublished={() => {
              setResult(
                (prev) =>
                  prev && { ...prev, status: 'published', scheduledAt: null },
              );
              router.refresh();
            }}
            onArchived={() => {
              setResult(null);
              router.refresh();
            }}
            onCaption={(nextCaption, nextHashtags) => {
              setCaption(nextCaption);
              setResult(
                (prev) =>
                  prev && {
                    ...prev,
                    caption: nextCaption,
                    hashtags: nextHashtags,
                  },
              );
            }}
            onDuplicated={(res) => {
              applySuccess(res);
              router.refresh();
            }}
          />
        </section>
      )}

      {posts.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-medium uppercase tracking-wide text-neutral-400">
            {t('recentHeading')}
          </h2>
          <ul className="divide-y divide-white/[0.06] rounded-lg border border-white/10">
            {posts.slice(0, 8).map((post) => {
              const thumb = post.assets[0]?.url;
              const label = snapshotLabel(post.listingSnapshot) || post.template;
              return (
                <li key={post.id}>
                  <button
                    type="button"
                    aria-label={t('recentPostAria', {
                      label,
                      date: formatDate(post.createdAt),
                    })}
                    onClick={() => loadPost(post)}
                    className="flex w-full items-center gap-3 p-3 text-left transition hover:bg-white/[0.03]"
                  >
                    {thumb ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={thumb}
                        alt=""
                        aria-hidden="true"
                        className="h-12 w-12 shrink-0 rounded object-cover"
                      />
                    ) : (
                      <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded bg-neutral-900 text-xs text-neutral-500">
                        —
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="block truncate text-sm text-neutral-100">
                          {label}
                        </span>
                        {post.status === 'scheduled' && (
                          <span className="shrink-0 rounded-full border border-sand-200/30 px-2 py-0.5 font-mono text-[9px] uppercase tracking-[0.14em] text-sand-100">
                            {t('status.scheduled')}
                            {post.scheduledAt
                              ? ` · ${formatDateTime(post.scheduledAt)}`
                              : ''}
                          </span>
                        )}
                        {post.status === 'published' && (
                          <span className="shrink-0 rounded-full border border-white/15 px-2 py-0.5 font-mono text-[9px] uppercase tracking-[0.14em] text-neutral-300">
                            {t('status.published')}
                          </span>
                        )}
                        {post.status === 'archived' && (
                          <span className="shrink-0 rounded-full border border-white/10 px-2 py-0.5 font-mono text-[9px] uppercase tracking-[0.14em] text-neutral-500">
                            {t('status.archived')}
                          </span>
                        )}
                      </span>
                      <span className="text-xs text-neutral-500">
                        {formatDate(post.createdAt)}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

const GENERATION_TICK_MS = 1_000;

function GenerationStatus({
  steps,
  stepDurationsSeconds,
}: {
  steps: string[];
  stepDurationsSeconds: number[];
}) {
  const t = useTranslations('marketingTab');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  useEffect(() => {
    const startedAt = Date.now();
    const timer = setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, GENERATION_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const activeIndex = progressStepIndex(elapsedSeconds, stepDurationsSeconds);

  return (
    <div
      role="status"
      aria-live="polite"
      className="rounded-lg border border-sand-200/20 bg-sand-200/[0.05] p-3"
    >
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-semibold text-neutral-100">
          {t('generationStatus.title')}
        </p>
        <span className="font-mono text-xs tabular-nums text-neutral-400">
          {t('generationStatus.elapsed', { seconds: elapsedSeconds })}
        </span>
      </div>
      <ol className="mt-3 grid gap-2 text-sm">
        {steps.map((step, index) => {
          const state =
            index < activeIndex
              ? 'done'
              : index === activeIndex
                ? 'active'
                : 'todo';
          return (
            <li
              key={step}
              className={`flex items-center gap-2 ${
                state === 'todo' ? 'text-neutral-500' : 'text-neutral-200'
              }`}
            >
              <span
                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border font-mono text-[10px] ${
                  state === 'done'
                    ? 'border-sand-200 bg-sand-200 text-neutral-950'
                    : state === 'active'
                      ? 'border-sand-200/60 text-sand-100'
                      : 'border-white/10 text-neutral-500'
                }`}
              >
                {state === 'done' ? '✓' : index + 1}
              </span>
              <span>{step}</span>
              {state === 'active' && (
                <span
                  className="h-2 w-2 animate-pulse rounded-full bg-sand-200"
                  aria-hidden="true"
                />
              )}
            </li>
          );
        })}
      </ol>
      <p className="mt-3 text-xs text-neutral-500">
        {t('generationStatus.expectation')}
      </p>
    </div>
  );
}

function opportunityReasonLabel(
  t: ReturnType<typeof useTranslations>,
  reasonKey: MarketingOpportunityReasonKey,
): string {
  return t(`opportunityReasons.${reasonKey}`);
}

function templateLabelsForOpportunity(
  t: ReturnType<typeof useTranslations>,
  template: MarketingTemplate,
): string {
  if ((QUICK_COMMANDS as readonly string[]).includes(template)) {
    return t(`commands.${template}`);
  }
  return t(`templates.${template}.label`);
}

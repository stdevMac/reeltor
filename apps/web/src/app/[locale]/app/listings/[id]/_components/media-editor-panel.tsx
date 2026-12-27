'use client';

import Link from 'next/link';
import {
  CircleNotch,
  Eye,
  EyeSlash,
  SlidersHorizontal,
  Star,
  Trash,
} from '@phosphor-icons/react';
import { Select } from '@/components/select';
import { ConfirmButton } from '@/components/confirm-button';
import { APP_CARD, APP_EYEBROW, APP_INPUT } from '@/components/app-chrome';
import { useInstanceConfig } from '@/components/instance-provider';
import type { Photo } from './media-types';

const TOUCHUP_IDS = ['declutter', 'sky_replace', 'virtual_stage', 'blemish_removal'] as const;
const ROOM_TAGS = [
  'general', 'kitchen', 'bathroom', 'bedroom', 'living', 'dining',
  'balcony', 'hallway', 'exterior', 'pool', 'garage', 'laundry', 'closet', 'office',
] as const;

export interface EditorLabels {
  emptyEditor: string;
  roomTagSelect: string;
  roomTagLabels: Record<(typeof ROOM_TAGS)[number], string>;
  classificationPending: string;
  classificationNeedsModel: string;
  classificationFailed: string;
  classificationErrorRetryable: string;
  classificationErrorReview: string;
  classificationRetryHint: string;
  classificationReviewHint: string;
  aiImprovements: string;
  presets: Record<(typeof TOUCHUP_IDS)[number], string>;
  before: string;
  after: string;
  makePublic: string;
  makePrivate: string;
  setCover: string;
  cover: string;
  delete: string;
  deleteAria: string;
  deleteConfirm: string;
  confirmAction: string;
  cancel: string;
  touchupErr: string;
  revertTouchup: string;
  revertTouchupConfirm: string;
  autoEnhanceLabel?: string;
  autoEnhanceBadge?: string;
  generativeTooltip?: string;
  generativeRequiresModelPrefix?: string;
  openIntegrationsLink?: string;
}

export function MediaEditorPanel({
  photo,
  isCover,
  busyPreset,
  generativeEnabled: generativeAvailable,
  locale = 'en',
  labels,
  onRoomTag,
  onTouchup,
  onRevertTouchup,
  onTogglePublic,
  onSetCover,
  onRemove,
}: {
  photo: Photo | null;
  isCover: boolean;
  // The preset currently applying (shows a spinner on that card), or null.
  busyPreset: string | null;
  /** Resolved server-side (image model + endpoint); falls back to the LLM flag. */
  generativeEnabled?: boolean;
  locale?: string;
  labels: EditorLabels;
  onRoomTag: (p: Photo, tag: string) => void;
  onTouchup: (p: Photo, preset: string) => void;
  onRevertTouchup: (p: Photo) => void;
  onTogglePublic: (p: Photo) => void;
  onSetCover: (p: Photo) => void;
  onRemove: (id: string) => void;
}) {
  const instance = useInstanceConfig();
  const generativeEnabled = generativeAvailable ?? instance.capabilities.ai;
  if (!photo) {
    return (
      <div className="flex h-full items-center justify-center rounded-2xl border border-dashed border-white/[0.10] bg-surface p-6 text-center text-sm text-neutral-400">
        {labels.emptyEditor}
      </div>
    );
  }

  const classificationNeedsModel =
    photo.classificationError === 'classification_configuration_unavailable';
  const classificationNeedsReview =
    photo.classificationError === 'classification_outcome_unknown';
  const classificationErrorMessage = classificationNeedsReview
    ? labels.classificationErrorReview
    : labels.classificationErrorRetryable;

  return (
    <div className={`${APP_CARD} space-y-6 p-5`}>
      {/* Category */}
      <div>
        <label htmlFor="media-editor-roomtag" className={`${APP_EYEBROW} text-sand-200`}>
          {labels.roomTagSelect}
        </label>
        <Select
          id="media-editor-roomtag"
          wrapperClassName="mt-2 w-full"
          value={photo.roomTag ?? 'general'}
          aria-label={labels.roomTagSelect}
          className={`${APP_INPUT} py-2 pl-3 pr-9`}
          onChange={(e) => onRoomTag(photo, e.target.value)}
        >
          {ROOM_TAGS.map((tag) => (
            <option key={tag} value={tag}>
              {labels.roomTagLabels[tag]}
            </option>
          ))}
        </Select>
        {photo.classificationStatus === 'pending' && (
          <p className="mt-2 text-xs font-medium text-amber-200">
            {labels.classificationPending}
          </p>
        )}
        {photo.classificationStatus === 'failed' && classificationNeedsModel && (
          <p className="mt-2 text-xs leading-relaxed text-neutral-400">
            {labels.classificationNeedsModel}
          </p>
        )}
        {photo.classificationStatus === 'failed' && !classificationNeedsModel && (
          <div className="mt-2 space-y-1">
            <p className="text-xs font-medium text-rose-300">
              {labels.classificationFailed} · {classificationErrorMessage}
            </p>
            <p className="text-xs leading-relaxed text-neutral-400">
              {classificationNeedsReview
                ? labels.classificationReviewHint
                : labels.classificationRetryHint}
            </p>
          </div>
        )}
      </div>

      {/* Photo enhancements ($0 local Sharp Auto-Enhance + optional AI presets) */}
      <div>
        <span className={`inline-flex items-center gap-1.5 ${APP_EYEBROW} text-sand-200`}>
          <SlidersHorizontal size={13} weight="bold" aria-hidden="true" className="text-sand-200" />
          {labels.aiImprovements}
        </span>
        <button
          type="button"
          data-testid="touchup-auto-enhance"
          disabled={busyPreset !== null}
          onClick={() => onTouchup(photo, 'auto_enhance')}
          className="mt-2 flex w-full items-center justify-between gap-2 rounded-xl border border-emerald-400/35 bg-emerald-400/[0.08] px-3.5 py-2.5 text-xs font-medium text-emerald-100 transition-colors duration-150 ease-out hover:bg-emerald-400/[0.14] disabled:opacity-50"
        >
          <span className="inline-flex items-center gap-1.5">
            {busyPreset === 'auto_enhance' && (
              <CircleNotch
                size={13}
                weight="bold"
                aria-hidden="true"
                className="animate-spin motion-reduce:animate-none"
              />
            )}
            <span>{labels.autoEnhanceLabel ?? 'Auto-Enhance (Sharp)'}</span>
          </span>
          <span className="rounded-md bg-emerald-400/20 px-2 py-0.5 text-xs font-medium text-emerald-200">
            {labels.autoEnhanceBadge ?? '$0 Local'}
          </span>
        </button>
        <div className="mt-2 grid grid-cols-2 gap-2">
          {TOUCHUP_IDS.map((id) => {
            const busy = busyPreset === id;
            const disabled = busyPreset !== null || !generativeEnabled;
            return (
              <button
                key={id}
                type="button"
                disabled={disabled}
                title={
                  !generativeEnabled
                    ? (labels.generativeTooltip ??
                      'Configure an AI image model in Settings -> Integrations & Keys to enable generative presets')
                    : undefined
                }
                onClick={() => onTouchup(photo, id)}
                className="flex items-center justify-center gap-1.5 rounded-xl border border-sand-300/30 bg-sand-300/[0.06] px-3 py-2.5 text-xs font-medium text-sand-100 transition-colors duration-150 ease-out hover:bg-sand-300/[0.12] disabled:cursor-not-allowed disabled:opacity-45"
              >
                {busy && (
                  <CircleNotch
                    size={13}
                    weight="bold"
                    aria-hidden="true"
                    className="animate-spin motion-reduce:animate-none"
                  />
                )}
                <span>{labels.presets[id]}</span>
              </button>
            );
          })}
        </div>
        {!generativeEnabled && (
          <p className="mt-1.5 text-xs text-neutral-400">
            {labels.generativeRequiresModelPrefix ?? 'Generative AI presets require an image model configured in'}{' '}
            <Link
              href={`/${locale}/app/settings?tab=integrations`}
              className="text-sand-200 underline underline-offset-2 hover:text-sand-100"
            >
              {labels.openIntegrationsLink ?? 'Settings -> Integrations & Keys'}
            </Link>
            .
          </p>
        )}
        {photo.touchedUpR2Key && photo.url && photo.touchedUrl && (
          <div className="mt-3 grid grid-cols-2 gap-2">
            <figure>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={photo.url} alt={labels.before} className="aspect-[4/3] w-full rounded-lg border border-white/[0.08] object-cover" />
              <figcaption className="mt-1 text-center text-xs font-medium text-neutral-400">{labels.before}</figcaption>
            </figure>
            <figure>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={photo.touchedUrl} alt={labels.after} className="aspect-[4/3] w-full rounded-lg border border-sand-300/40 object-cover" />
              <figcaption className="mt-1 text-center text-xs font-medium text-sand-200">{labels.after}</figcaption>
            </figure>
            <div className="col-span-2">
              <ConfirmButton
                labels={{
                  trigger: labels.revertTouchup,
                  confirmMessage: labels.revertTouchupConfirm,
                  confirm: labels.confirmAction,
                  cancel: labels.cancel,
                }}
                onConfirm={() => onRevertTouchup(photo)}
                className="inline-flex items-center gap-2 rounded-lg border border-white/[0.08] bg-surface-elevated px-3.5 py-2 text-xs font-medium text-neutral-300 transition-colors duration-150 ease-out hover:border-sand-300/50 hover:bg-sand-300/[0.08] hover:text-sand-100"
                confirmingClassName="flex w-full flex-wrap items-center gap-2"
                confirmButtonClassName="rounded-lg bg-sand-200 px-3 py-1 text-xs font-medium text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 disabled:opacity-40"
              >
                {labels.revertTouchup}
              </ConfirmButton>
            </div>
          </div>
        )}
      </div>

      {/* Actions */}
      <div className="flex flex-wrap gap-2 border-t border-white/[0.08] pt-4">
        <button
          type="button"
          aria-label={photo.isPublic ? labels.makePublic : labels.makePrivate}
          onClick={() => onTogglePublic(photo)}
          className={
            'inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors duration-150 ease-out ' +
            (photo.isPublic
              ? 'bg-sand-200 text-neutral-950 hover:bg-sand-100'
              : 'border border-white/[0.08] bg-surface-elevated text-neutral-300 hover:bg-surface-hover')
          }
        >
          {photo.isPublic ? <Eye size={15} weight="bold" aria-hidden="true" /> : <EyeSlash size={15} weight="bold" aria-hidden="true" />}
          {photo.isPublic ? labels.makePublic : labels.makePrivate}
        </button>
        <button
          type="button"
          onClick={() => onSetCover(photo)}
          disabled={isCover}
          className="inline-flex items-center gap-2 rounded-lg border border-sand-300/40 bg-surface-elevated px-3.5 py-2 text-xs font-medium text-sand-100 transition-colors duration-150 ease-out hover:bg-sand-300/[0.1] disabled:opacity-40"
        >
          <Star size={15} weight={isCover ? 'fill' : 'bold'} aria-hidden="true" />
          {labels.setCover}
        </button>
        <ConfirmButton
          labels={{
            trigger: labels.delete,
            confirmMessage: labels.deleteConfirm,
            confirm: labels.confirmAction,
            cancel: labels.cancel,
          }}
          ariaLabel={labels.deleteAria}
          onConfirm={() => onRemove(photo.id)}
          className="inline-flex items-center gap-2 rounded-lg border border-white/[0.08] bg-surface-elevated px-3.5 py-2 text-xs font-medium text-neutral-300 transition-colors duration-150 ease-out hover:border-rose-500/60 hover:bg-rose-500/15 hover:text-rose-100"
          confirmingClassName="flex w-full flex-wrap items-center gap-2"
          confirmButtonClassName="rounded-lg bg-rose-500 px-3 py-1 text-xs font-medium text-white transition-colors duration-150 ease-out hover:bg-rose-400 disabled:opacity-40"
        >
          <Trash size={15} weight="bold" aria-hidden="true" />
          {labels.delete}
        </ConfirmButton>
      </div>
    </div>
  );
}

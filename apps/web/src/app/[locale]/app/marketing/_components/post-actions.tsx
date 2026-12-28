'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmButton } from '@/components/confirm-button';
import {
  APP_BADGE,
  APP_BTN_SECONDARY,
  APP_CARD,
  APP_INPUT,
} from '@/components/app-chrome';
import { useInstanceConfig } from '@/components/instance-provider';
import {
  archiveMarketingPostAction,
  duplicateMarketingPostAction,
  markMarketingPostPublishedAction,
  regenerateMarketingCaptionAction,
  scheduleMarketingPostAction,
  unscheduleMarketingPostAction,
  type GenerateResult,
} from '../_actions';
import type { StudioErrorCode } from './error-support';

type GenerateSuccess = Extract<GenerateResult, { ok: true }>;

const NOTICE_MS = 4_000;

/** "YYYY-MM-DDTHH:mm" local floor for the datetime-local min attribute. */
function datetimeLocalMin(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(
    now.getDate(),
  )}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

export function PostActions({
  postId,
  status,
  scheduledAt,
  disabled,
  formatDateTime,
  onError,
  onScheduled,
  onUnscheduled,
  onPublished,
  onArchived,
  onCaption,
  onDuplicated,
}: {
  postId: string;
  status: string;
  scheduledAt: string | null;
  disabled?: boolean;
  formatDateTime(iso: string): string;
  onError(code: StudioErrorCode): void;
  onScheduled(scheduledAtIso: string): void;
  onUnscheduled(): void;
  onPublished(): void;
  onArchived(): void;
  onCaption(caption: string, hashtags: string[]): void;
  onDuplicated(result: GenerateSuccess): void;
}) {
  const t = useTranslations('marketingTab');
  const { productName, authProviders } = useInstanceConfig();
  const emailOn = authProviders.email;
  const brand = productName || 'Realtor';
  const [pending, startTransition] = useTransition();
  const [scheduleValue, setScheduleValue] = useState('');
  // The agent's own clock, which the server does not know while rendering.
  const [scheduleMin, setScheduleMin] = useState<string>();
  useEffect(() => setScheduleMin(datetimeLocalMin(new Date())), []);
  const [noticeKey, setNoticeKey] = useState<string | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    },
    [],
  );

  function flash(key: string) {
    setNoticeKey(key);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNoticeKey(null), NOTICE_MS);
  }

  const busy = pending || disabled;
  const scheduleDate = scheduleValue ? new Date(scheduleValue) : null;
  const scheduleIsFuture =
    !!scheduleDate &&
    Number.isFinite(scheduleDate.getTime()) &&
    scheduleDate.getTime() > Date.now();

  function submitSchedule() {
    if (!scheduleIsFuture || !scheduleDate) return;
    const scheduledAtIso = scheduleDate.toISOString();
    startTransition(async () => {
      const res = await scheduleMarketingPostAction({
        postId,
        scheduledAt: scheduledAtIso,
      });
      if (!res.ok) {
        onError(res.error);
        return;
      }
      setScheduleValue('');
      onScheduled(scheduledAtIso);
      flash('notices.scheduled');
    });
  }

  function submitUnschedule() {
    startTransition(async () => {
      const res = await unscheduleMarketingPostAction({ postId });
      if (!res.ok) {
        onError(res.error);
        return;
      }
      onUnscheduled();
      flash('notices.unscheduled');
    });
  }

  function submitPublished() {
    startTransition(async () => {
      const res = await markMarketingPostPublishedAction({ postId });
      if (!res.ok) {
        onError(res.error);
        return;
      }
      onPublished();
      flash('notices.published');
    });
  }

  function submitArchive() {
    startTransition(async () => {
      const res = await archiveMarketingPostAction({ postId });
      if (!res.ok) {
        onError(res.error);
        return;
      }
      onArchived();
    });
  }

  function submitRegenerate() {
    startTransition(async () => {
      const res = await regenerateMarketingCaptionAction({ postId });
      if (!res.ok) {
        onError(res.error);
        return;
      }
      onCaption(res.caption, res.hashtags);
      flash('notices.captionRegenerated');
    });
  }

  function submitDuplicate() {
    startTransition(async () => {
      const res = await duplicateMarketingPostAction({
        postId,
        requestId: crypto.randomUUID(),
      });
      if (!res.ok) {
        onError(res.error);
        return;
      }
      onDuplicated(res);
      flash('notices.duplicated');
    });
  }

  const secondaryButton = APP_BTN_SECONDARY;

  return (
    <section className={`${APP_CARD} space-y-3 p-4`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-neutral-100">
          {t('postActions.heading')}
        </h3>
        {noticeKey && (
          <span role="status" className="text-xs text-sand-200">
            {t(noticeKey)}
          </span>
        )}
      </div>

      {status === 'scheduled' && scheduledAt ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className={`${APP_BADGE} border-sand-200/30 bg-sand-200/[0.08] tabular-nums text-sand-100`}>
            {t('status.scheduled')} · {formatDateTime(scheduledAt)}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={submitUnschedule}
            className={secondaryButton}
          >
            {t('schedule.unschedule')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={submitPublished}
            className={secondaryButton}
          >
            {t('schedule.markPublished')}
          </button>
        </div>
      ) : status === 'published' ? (
        <span className={`${APP_BADGE} text-neutral-300`}>
          {t('status.published')}
        </span>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-sm text-neutral-300">
              {t('schedule.dateTime')}
              <input
                type="datetime-local"
                value={scheduleValue}
                min={scheduleMin}
                disabled={busy}
                onChange={(event) => setScheduleValue(event.target.value)}
                className={`${APP_INPUT} w-auto`}
              />
            </label>
            <button
              type="button"
              disabled={busy || !scheduleIsFuture}
              onClick={submitSchedule}
              className={secondaryButton}
            >
              {t('schedule.save')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={submitPublished}
              className={secondaryButton}
            >
              {t('schedule.markPublished')}
            </button>
          </div>
          <p className="text-xs text-neutral-500">
            {t(emailOn ? 'postActions.scheduleHint' : 'postActions.scheduleHintNoEmail', { brand })}
          </p>
        </div>
      )}

      <div className="flex flex-wrap gap-2 border-t border-white/[0.06] pt-3">
        <button
          type="button"
          disabled={busy}
          onClick={submitDuplicate}
          className={secondaryButton}
        >
          {t('gallery.duplicate')}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={submitRegenerate}
          className={secondaryButton}
        >
          {t('result.regenerateCaption')}
        </button>
        <ConfirmButton
          disabled={busy}
          onConfirm={submitArchive}
          labels={{
            trigger: t('postActions.archive'),
            confirmMessage: t('postActions.archiveConfirm'),
            confirm: t('postActions.archive'),
            cancel: t('schedule.cancel'),
          }}
          className={secondaryButton}
        />
      </div>
    </section>
  );
}

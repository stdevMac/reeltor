'use client';

import { useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import {
  ORG_NAME_MAX,
  ORG_NAME_MIN,
  ORG_NAME_UTF16_CEILING,
  hasDisallowedOrgNameChars,
  normalizeOrgDisplayName,
  unicodeCodePointLength,
} from '@reeltor/db/org-name';
import { useRouter } from '@/i18n/navigation';
import { useToast } from '@/components/toast';
import { createTeamAction } from '../_actions';
import { teamErrorMessage } from '../_error-message';
import { APP_EYEBROW } from '@/components/app-chrome';

/**
 * Plan-eligible solo path: a single name field that turns the current user into
 * the manager/owner of a new brokerage. On success the page re-renders straight
 * into the management view (the org context now exists).
 *
 * Client hints mirror the pure org-name contract (NFC, controls/format, code
 * points). HTML maxLength uses a 160 UTF-16 ceiling; submit validates 80 code
 * points. Server remains authoritative.
 */
export function CreateTeamForm() {
  const t = useTranslations('team');
  const router = useRouter();
  const toast = useToast();
  const [name, setName] = useState('');
  const [pending, startTransition] = useTransition();

  function submit() {
    const trimmed = normalizeOrgDisplayName(name);
    if (hasDisallowedOrgNameChars(trimmed)) {
      toast.error(t('errors.name_invalid'));
      return;
    }
    const len = unicodeCodePointLength(trimmed);
    if (len < ORG_NAME_MIN) {
      toast.error(t('errors.name_too_short'));
      return;
    }
    if (len > ORG_NAME_MAX) {
      toast.error(t('errors.name_too_long'));
      return;
    }
    startTransition(async () => {
      const res = await createTeamAction({ name: trimmed });
      if (res.ok) {
        // First activation: land on the management view with invite emphasized.
        router.replace('/app/team?created=1');
        router.refresh();
      } else {
        toast.error(teamErrorMessage(res.error, t));
      }
    });
  }

  return (
    <form
      // maxLength is a UTF-16 ceiling (160), not the 80 code-point bound.
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <p className="text-[13px] leading-relaxed text-neutral-400">
        {t('create.soloNote')}
      </p>

      <label className="mt-5 block">
        <span className={`block ${APP_EYEBROW} text-neutral-400`}>
          {t('create.nameLabel')}
        </span>
        <input
          type="text"
          name="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('create.namePlaceholder')}
          autoComplete="organization"
          minLength={ORG_NAME_MIN}
          maxLength={ORG_NAME_UTF16_CEILING}
          required
          disabled={pending}
          className="mt-1.5 w-full rounded-lg border border-white/[0.08] bg-white/[0.02] px-3 py-2 text-[14px] text-neutral-100 outline-none transition placeholder:text-neutral-500 focus:border-sand-300/40 focus:ring-2 focus:ring-sand-300/30 disabled:opacity-50"
        />
      </label>

      <button
        type="submit"
        disabled={pending}
        className="mt-5 inline-flex items-center gap-2 rounded-full bg-sand-200 px-5 py-2.5 text-[14px] font-medium text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.5)] transition active:scale-[0.98] hover:bg-sand-100 disabled:opacity-50"
      >
        {pending ? t('create.creating') : t('create.cta')}
      </button>
    </form>
  );
}

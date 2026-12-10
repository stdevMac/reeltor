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
import { updateOrgProfileAction } from '../_actions';
import { teamErrorMessage } from '../_error-message';
import { APP_EYEBROW } from '@/components/app-chrome';

/**
 * Owner-only company profile: edit the team name and the brand text stamped on
 * every member's generated videos/posts. An empty brand field clears it (members
 * fall back to their personal brand). Rendered only in the owner view of the
 * Team page; the server action re-checks ownership.
 *
 * Client hints mirror the pure org-name contract (NFC, controls/format, code
 * points). HTML maxLength uses a 160 UTF-16 ceiling (80 astral code points);
 * submit validates the real 80 code-point bound. Server remains authoritative.
 */
export function CompanyProfileForm({
  initialName,
  initialBrandName,
}: {
  initialName: string;
  initialBrandName: string;
}) {
  const t = useTranslations('team');
  const router = useRouter();
  const toast = useToast();
  const [name, setName] = useState(initialName);
  const [brandName, setBrandName] = useState(initialBrandName);
  const [pending, startTransition] = useTransition();

  function submit() {
    const trimmedName = normalizeOrgDisplayName(name);
    const trimmedBrand = normalizeOrgDisplayName(brandName);
    if (hasDisallowedOrgNameChars(trimmedName)) {
      toast.error(t('errors.name_invalid'));
      return;
    }
    const nameLen = unicodeCodePointLength(trimmedName);
    if (nameLen < ORG_NAME_MIN) {
      toast.error(t('errors.name_too_short'));
      return;
    }
    if (nameLen > ORG_NAME_MAX) {
      toast.error(t('errors.name_too_long'));
      return;
    }
    // Empty brand clears; non-empty brand must match company name rules.
    if (trimmedBrand.length > 0) {
      if (hasDisallowedOrgNameChars(trimmedBrand)) {
        toast.error(t('errors.name_invalid'));
        return;
      }
      const brandLen = unicodeCodePointLength(trimmedBrand);
      if (brandLen < ORG_NAME_MIN || brandLen > ORG_NAME_MAX) {
        toast.error(
          t(
            brandLen > ORG_NAME_MAX
              ? 'errors.name_too_long'
              : 'errors.name_too_short',
          ),
        );
        return;
      }
    }
    startTransition(async () => {
      const res = await updateOrgProfileAction({
        name: trimmedName,
        brandName: trimmedBrand,
      });
      if (res.ok) {
        toast.success(t('companyProfile.saved'));
        router.refresh();
      } else {
        toast.error(teamErrorMessage(res.error, t));
      }
    });
  }

  return (
    <form
      // maxLength is a UTF-16 ceiling (160), not the 80 code-point bound.
      // Code-point / format policy is enforced in submit() and on the server.
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label className="block">
        <span className={`block ${APP_EYEBROW} text-neutral-400`}>
          {t('companyProfile.nameLabel')}
        </span>
        <input
          type="text"
          name="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoComplete="organization"
          minLength={ORG_NAME_MIN}
          maxLength={ORG_NAME_UTF16_CEILING}
          required
          disabled={pending}
          className="mt-1.5 w-full rounded-lg border border-white/[0.08] bg-white/[0.02] px-3 py-2 text-[14px] text-neutral-100 outline-none transition placeholder:text-neutral-500 focus:border-sand-300/40 focus:ring-2 focus:ring-sand-300/30 disabled:opacity-50"
        />
      </label>

      <label className="mt-5 block">
        <span className={`block ${APP_EYEBROW} text-neutral-400`}>
          {t('companyProfile.brandLabel')}
        </span>
        <input
          type="text"
          name="brandName"
          value={brandName}
          onChange={(e) => setBrandName(e.target.value)}
          autoComplete="off"
          maxLength={ORG_NAME_UTF16_CEILING}
          disabled={pending}
          className="mt-1.5 w-full rounded-lg border border-white/[0.08] bg-white/[0.02] px-3 py-2 text-[14px] text-neutral-100 outline-none transition placeholder:text-neutral-500 focus:border-sand-300/40 focus:ring-2 focus:ring-sand-300/30 disabled:opacity-50"
        />
        <span className="mt-1.5 block text-[12px] text-neutral-500">
          {t('companyProfile.brandHelp')}
        </span>
      </label>

      <button
        type="submit"
        disabled={pending}
        className="mt-5 inline-flex items-center gap-2 rounded-full bg-sand-200 px-5 py-2.5 text-[14px] font-medium text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.5)] transition active:scale-[0.98] hover:bg-sand-100 disabled:opacity-50"
      >
        {t('companyProfile.save')}
      </button>
    </form>
  );
}

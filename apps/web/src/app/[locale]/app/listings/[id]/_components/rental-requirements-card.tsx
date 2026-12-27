'use client';

import { useState } from 'react';
import type { RentalRequirements } from '@reeltor/db';
// Subpath import: qualification is pure (markets only). The package barrel
// re-exports agent/contact/services which pull Postgres — unsafe in 'use client'.
import { getQualificationSchema } from '@reeltor/listings/qualification';
import type { MarketCode } from '@reeltor/listings/markets';
import { setRentalRequirementsAction } from '../_actions';
import { TagInput } from '../../../settings/_components/tag-input';
import {
  APP_BTN_PRIMARY,
  APP_BTN_SECONDARY,
  APP_EYEBROW,
  APP_INPUT,
  APP_PANEL,
} from '@/components/app-chrome';

function summary(reqs: RentalRequirements | null, market: string | null, labels: { months: string; petsYes: string; petsNo: string }): string | null {
  if (!reqs) return null;
  const parts: string[] = [];
  if (reqs.incomeMultiple != null) parts.push(`${reqs.incomeMultiple}x`);
  if (reqs.acceptedGuarantees?.length) {
    const suggested = getQualificationSchema(market as MarketCode | null).rental.suggestedGuarantees;
    parts.push(reqs.acceptedGuarantees.map((g) => suggested.includes(g) ? g : g).join(', '));
  }
  if (reqs.upfrontMonths != null) parts.push(`${reqs.upfrontMonths} ${labels.months}`);
  if (reqs.petsAllowed != null) parts.push(reqs.petsAllowed ? labels.petsYes : labels.petsNo);
  if (reqs.otherConditions) parts.push(reqs.otherConditions);
  return parts.length > 0 ? parts.join(' · ') : null;
}

interface RentalRequirementsCardProps {
  locale: string;
  listingId: string;
  operationType: string | null;
  listingReqs: RentalRequirements | null;
  agentReqs: RentalRequirements | null;
  market: string | null;
  labels: {
    title: string;
    usingDefault: string;
    customizeLabel: string;
    backToDefault: string;
    save: string;
    saving: string;
    addTag: string;
    removeTag: string;
    months: string;
    incomeMultiple: string;
    guarantees: string;
    guaranteesExtra: string;
    upfrontMonths: string;
    pets: string;
    petsYes: string;
    petsNo: string;
    petsUnset: string;
    otherConditions: string;
  };
  guaranteeLabels: Record<string, string>;
}

export function RentalRequirementsCard({
  locale,
  listingId,
  operationType,
  listingReqs,
  agentReqs,
  market,
  labels,
  guaranteeLabels,
}: RentalRequirementsCardProps) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);

  if (operationType !== 'rent' && operationType !== 'temporary') return null;

  const effective = listingReqs ?? agentReqs;
  const effectiveSummary = summary(effective, market, labels);
  const suggested = getQualificationSchema(market as MarketCode | null).rental.suggestedGuarantees;
  const editDefault = listingReqs ?? agentReqs ?? {};

  const handleSave = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);

    const num = (name: string): number | null => {
      const raw = String(fd.get(name) ?? '').trim().replace(',', '.');
      if (!raw) return null;
      const n = Number(raw);
      return Number.isFinite(n) ? n : null;
    };

    const guarantees = [
      ...fd.getAll('rrGuarantees').map((v) => String(v ?? '').trim()),
      ...((): string[] => {
        const raw = fd.get('rrGuaranteesExtra');
        if (typeof raw !== 'string' || !raw.trim()) return [];
        try {
          const p: unknown = JSON.parse(raw);
          return Array.isArray(p) ? p.filter((v): v is string => typeof v === 'string') : [];
        } catch { return []; }
      })(),
    ].filter(Boolean);
    const deduped = [...new Set(guarantees)];

    const petsRaw = String(fd.get('rrPets') ?? '');
    const petsAllowed = petsRaw === 'yes' ? true : petsRaw === 'no' ? false : null;
    const otherConditions = String(fd.get('rrOtherConditions') ?? '').trim().slice(0, 500) || null;

    const incomeMultiple = num('rrIncomeMultiple');
    const upfrontMonths = num('rrUpfrontMonths');

    setSaving(true);
    try {
      if (
        incomeMultiple === null && upfrontMonths === null && deduped.length === 0 &&
        petsAllowed === null && otherConditions === null
      ) {
        await setRentalRequirementsAction(locale, listingId, null);
      } else {
        await setRentalRequirementsAction(locale, listingId, {
          incomeMultiple,
          acceptedGuarantees: deduped,
          upfrontMonths,
          petsAllowed,
          otherConditions,
        });
      }
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  const handleBackToDefault = async () => {
    await setRentalRequirementsAction(locale, listingId, null);
    setEditing(false);
  };

  if (editing) {
    return (
      <form method="post" onSubmit={handleSave} className="rounded-xl border border-sand-300/20 bg-sand-300/[0.04] p-4">
        <p className={`${APP_EYEBROW} text-sand-200`}>
          {labels.title}
        </p>
        <div className="mt-3 space-y-3">
          <label className="block">
            <span className={`block ${APP_EYEBROW} text-neutral-400`}>
              {labels.incomeMultiple}
            </span>
            <input
              name="rrIncomeMultiple"
              type="number"
              min={1}
              max={10}
              step={0.5}
              defaultValue={editDefault.incomeMultiple ?? ''}
              className={`mt-1.5 ${APP_INPUT}`}
            />
          </label>

          <fieldset>
            <legend className={`block ${APP_EYEBROW} text-neutral-400`}>
              {labels.guarantees}
            </legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {suggested.map((key) => (
                <label
                  key={key}
                  className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-white/[0.08] bg-surface-elevated px-3 py-1.5 text-xs font-medium text-neutral-200 transition-colors duration-150 ease-out has-checked:border-sand-300/60 has-checked:bg-sand-300/[0.08] has-checked:text-sand-100"
                >
                  <input
                    type="checkbox"
                    name="rrGuarantees"
                    value={key}
                    defaultChecked={(editDefault.acceptedGuarantees ?? []).includes(key)}
                    className="h-3.5 w-3.5 accent-sand-300"
                  />
                  {guaranteeLabels[key] ?? key}
                </label>
              ))}
            </div>
            <div className="mt-2">
              <TagInput
                name="rrGuaranteesExtra"
                initial={(editDefault.acceptedGuarantees ?? []).filter((g) => !suggested.includes(g))}
                placeholder={labels.guaranteesExtra}
                addLabel={labels.addTag}
                removeLabel={labels.removeTag}
                ariaLabel={labels.guaranteesExtra}
              />
            </div>
          </fieldset>

          <label className="block">
            <span className={`block ${APP_EYEBROW} text-neutral-400`}>
              {labels.upfrontMonths}
            </span>
            <input
              name="rrUpfrontMonths"
              type="number"
              min={0}
              max={12}
              step={0.5}
              defaultValue={editDefault.upfrontMonths ?? ''}
              className={`mt-1.5 ${APP_INPUT}`}
            />
          </label>

          <label className="block">
            <span className={`block ${APP_EYEBROW} text-neutral-400`}>
              {labels.pets}
            </span>
            <select
              name="rrPets"
              defaultValue={
                editDefault.petsAllowed == null ? '' : editDefault.petsAllowed ? 'yes' : 'no'
              }
              className={`mt-1.5 ${APP_INPUT}`}
            >
              <option value="">{labels.petsUnset}</option>
              <option value="yes">{labels.petsYes}</option>
              <option value="no">{labels.petsNo}</option>
            </select>
          </label>

          <label className="block">
            <span className={`block ${APP_EYEBROW} text-neutral-400`}>
              {labels.otherConditions}
            </span>
            <textarea
              name="rrOtherConditions"
              maxLength={500}
              rows={2}
              defaultValue={editDefault.otherConditions ?? ''}
              className={`mt-1.5 ${APP_INPUT}`}
            />
          </label>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="submit"
            disabled={saving}
            className={APP_BTN_PRIMARY}
          >
            {saving ? labels.saving : labels.save}
          </button>
          <button
            type="button"
            onClick={handleBackToDefault}
            className={APP_BTN_SECONDARY}
          >
            {labels.backToDefault}
          </button>
        </div>
      </form>
    );
  }

  return (
    <div className={`${APP_PANEL} flex flex-wrap items-center gap-3`}>
      <div className="flex-1">
        <p className={`${APP_EYEBROW} text-sand-200`}>
          {labels.title}
        </p>
        <p className="mt-1.5 max-w-[60ch] text-sm leading-relaxed text-neutral-400">
          {listingReqs ? effectiveSummary : `${labels.usingDefault}${agentReqs ? ` · ${effectiveSummary}` : ''}`}
        </p>
      </div>
      <button
        type="button"
        onClick={() => setEditing(true)}
        className={APP_BTN_SECONDARY}
      >
        {listingReqs ? labels.customizeLabel : labels.customizeLabel}
      </button>
    </div>
  );
}

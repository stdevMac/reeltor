import type { LeadStage } from '@reeltor/db';
import { LEAD_STAGES } from '@reeltor/db';
import { APP_EYEBROW } from '@/components/app-chrome';

export interface StageChangerLabels {
  stageAria: string;
  reasonLabel: string;
  reasonPlaceholder: string;
  submit: string;
  stageLabels: Record<LeadStage, string>;
}

/**
 * Server-rendered stage picker with a required free-text reason.
 * No client state: works without JS so a teammate on a slow link can still move
 * a buyer and leave an explanation for the rest of the team.
 */
export function StageChanger({
  current,
  action,
  labels,
}: {
  current: LeadStage;
  action: (formData: FormData) => Promise<void>;
  labels: StageChangerLabels;
}) {
  return (
    <form
      action={action}
      className="mt-4 flex flex-wrap items-end gap-2 rounded-2xl border border-white/[0.06] bg-white/[0.015] px-3 py-3"
      data-testid="stage-changer"
    >
      <label className="flex min-w-[10rem] flex-1 flex-col gap-1">
        <span className={`${APP_EYEBROW} text-neutral-500`}>
          {labels.stageAria}
        </span>
        <select
          name="stage"
          defaultValue={current}
          aria-label={labels.stageAria}
          className="rounded-full border border-white/15 bg-white/[0.03] py-1.5 pl-3 pr-8 font-mono text-[10.5px] uppercase tracking-[0.16em] text-neutral-100 outline-none transition hover:border-white/25 focus:border-sand-300/60"
        >
          {LEAD_STAGES.map((stage) => (
            <option key={stage} value={stage}>
              {labels.stageLabels[stage]}
            </option>
          ))}
        </select>
      </label>
      <label className="flex min-w-[12rem] flex-[2] flex-col gap-1">
        <span className={`${APP_EYEBROW} text-neutral-500`}>
          {labels.reasonLabel}
        </span>
        <input
          name="reason"
          type="text"
          required
          maxLength={500}
          placeholder={labels.reasonPlaceholder}
          className="rounded-full border border-white/15 bg-white/[0.03] px-3 py-1.5 text-[13px] text-neutral-100 placeholder:text-neutral-500 outline-none transition focus:border-sand-300/60"
        />
      </label>
      <button
        type="submit"
        className="rounded-full bg-sand-200 px-4 py-1.5 text-[12.5px] font-medium text-neutral-950 transition active:scale-[0.98] hover:bg-sand-100"
      >
        {labels.submit}
      </button>
    </form>
  );
}

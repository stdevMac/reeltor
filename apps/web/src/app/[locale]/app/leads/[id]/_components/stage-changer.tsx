import type { LeadStage } from '@reeltor/db';
import { LEAD_STAGES } from '@reeltor/db';
import {
  APP_BTN_PRIMARY,
  APP_EYEBROW,
  APP_INPUT,
  APP_PANEL,
} from '@/components/app-chrome';
import { Select, selectCls } from '@/components/select';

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
      className={`mt-4 flex flex-wrap items-end gap-3 ${APP_PANEL}`}
      data-testid="stage-changer"
    >
      <label className="flex min-w-[10rem] flex-1 flex-col gap-1.5">
        <span className={`${APP_EYEBROW} text-neutral-400`}>
          {labels.stageAria}
        </span>
        <Select
          name="stage"
          defaultValue={current}
          aria-label={labels.stageAria}
          wrapperClassName="w-full"
          className={selectCls}
        >
          {LEAD_STAGES.map((stage) => (
            <option key={stage} value={stage}>
              {labels.stageLabels[stage]}
            </option>
          ))}
        </Select>
      </label>
      <label className="flex min-w-[12rem] flex-[2] flex-col gap-1.5">
        <span className={`${APP_EYEBROW} text-neutral-400`}>
          {labels.reasonLabel}
        </span>
        <input
          name="reason"
          type="text"
          required
          maxLength={500}
          placeholder={labels.reasonPlaceholder}
          className={APP_INPUT}
        />
      </label>
      <button
        type="submit"
        className={APP_BTN_PRIMARY}
      >
        {labels.submit}
      </button>
    </form>
  );
}

import { setAvailabilityAction } from '../_actions';
import { APP_EYEBROW } from '@/components/app-chrome';

/**
 * Server-rendered availability flip for lead round-robin. Managers can toggle
 * any member; agents only see their own form (enforced in the action).
 */
export function AvailabilityToggle({
  userId,
  acceptingLeads,
  labels,
}: {
  userId: string;
  acceptingLeads: boolean;
  labels: {
    accepting: string;
    paused: string;
    turnOn: string;
    turnOff: string;
  };
}) {
  return (
    <form
      action={async (formData) => {
        await setAvailabilityAction(formData);
      }}
      className="inline-flex items-center gap-2"
      data-testid="availability-toggle"
    >
      <input type="hidden" name="userId" value={userId} />
      <input
        type="hidden"
        name="acceptingLeads"
        value={acceptingLeads ? 'false' : 'true'}
      />
      <span
        className={`${APP_EYEBROW} ${
          acceptingLeads ? 'text-emerald-300/90' : 'text-neutral-500'
        }`}
      >
        {acceptingLeads ? labels.accepting : labels.paused}
      </span>
      <button
        type="submit"
        className="rounded-full border border-white/15 bg-white/[0.03] px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.16em] text-neutral-200 transition hover:border-white/25"
      >
        {acceptingLeads ? labels.turnOff : labels.turnOn}
      </button>
    </form>
  );
}

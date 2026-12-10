import { APP_EYEBROW } from '@/components/app-chrome';

/**
 * Manager-only assignee picker. Server-rendered form (no client state) so a
 * teammate on a slow link can still hand a buyer to a free agent.
 */
export function AssignLead({
  action,
  members,
  currentUserId,
  labels,
}: {
  action: (formData: FormData) => Promise<void>;
  members: { userId: string; name: string }[];
  currentUserId: string | null;
  labels: {
    title: string;
    submit: string;
    unavailable: string;
  };
}) {
  const options = members.filter((m) => m.userId !== currentUserId);
  if (options.length === 0) {
    return (
      <p
        className="mt-4 font-mono text-[10.5px] uppercase tracking-[0.16em] text-neutral-500"
        data-testid="assign-lead-unavailable"
      >
        {labels.unavailable}
      </p>
    );
  }

  return (
    <form
      action={action}
      className="mt-4 flex flex-wrap items-end gap-2 rounded-2xl border border-white/[0.06] bg-white/[0.015] px-3 py-3"
      data-testid="assign-lead"
    >
      <label className="flex min-w-[12rem] flex-1 flex-col gap-1">
        <span className={`${APP_EYEBROW} text-neutral-500`}>
          {labels.title}
        </span>
        <select
          name="toUserId"
          required
          defaultValue={options[0]!.userId}
          aria-label={labels.title}
          className="rounded-full border border-white/15 bg-white/[0.03] py-1.5 pl-3 pr-8 font-mono text-[10.5px] uppercase tracking-[0.16em] text-neutral-100 outline-none transition hover:border-white/25 focus:border-sand-300/60"
        >
          {options.map((m) => (
            <option key={m.userId} value={m.userId}>
              {m.name}
            </option>
          ))}
        </select>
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

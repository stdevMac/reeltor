import { APP_BTN_PRIMARY, APP_EYEBROW, APP_PANEL } from '@/components/app-chrome';
import { Select, selectCls } from '@/components/select';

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
        className="mt-4 text-xs font-medium text-neutral-400"
        data-testid="assign-lead-unavailable"
      >
        {labels.unavailable}
      </p>
    );
  }

  return (
    <form
      action={action}
      className={`mt-4 flex flex-wrap items-end gap-3 ${APP_PANEL}`}
      data-testid="assign-lead"
    >
      <label className="flex min-w-[12rem] flex-1 flex-col gap-1.5">
        <span className={`${APP_EYEBROW} text-neutral-400`}>
          {labels.title}
        </span>
        <Select
          name="toUserId"
          required
          defaultValue={options[0]!.userId}
          aria-label={labels.title}
          wrapperClassName="w-full"
          className={selectCls}
        >
          {options.map((m) => (
            <option key={m.userId} value={m.userId}>
              {m.name}
            </option>
          ))}
        </Select>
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

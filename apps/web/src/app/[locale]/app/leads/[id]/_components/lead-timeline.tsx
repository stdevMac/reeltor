import type { LeadEventRow } from '@reeltor/db';
import { formatLocalDateTime } from '@/lib/day-range';
import { APP_BTN_PRIMARY, APP_EYEBROW, APP_INPUT } from '@/components/app-chrome';

export interface LeadTimelineLabels {
  title: string;
  placeholder: string;
  submit: string;
  empty: string;
  authorAi: string;
  authorSystem: string;
}

export function LeadTimeline({
  events,
  describe,
  authorNames,
  labels,
  action,
  locale,
  timeZone = 'UTC',
}: {
  events: LeadEventRow[];
  /** What an entry says, in the reader's language. */
  describe: (event: LeadEventRow) => string | null;
  authorNames: Map<string, string>;
  labels: LeadTimelineLabels;
  /** Omit to show the timeline without the add-note form. */
  action?: (formData: FormData) => Promise<void>;
  locale: string;
  timeZone?: string;
}) {
  return (
    <section className="mt-10" data-testid="lead-timeline">
      <h3 className={`${APP_EYEBROW} text-sand-200`}>
        {labels.title}
      </h3>
      {action && (
      <form action={action} className="mt-3">
        <textarea
          name="note"
          rows={3}
          maxLength={4000}
          placeholder={labels.placeholder}
          className={`block ${APP_INPUT} px-4 py-3 leading-relaxed`}
        />
        <div className="mt-2 flex justify-end">
          <button
            type="submit"
            className={APP_BTN_PRIMARY}
          >
            {labels.submit}
          </button>
        </div>
      </form>
      )}
      {events.length === 0 ? (
        <p className="mt-4 text-sm text-neutral-400">{labels.empty}</p>
      ) : (
        <ol className="mt-5 space-y-4 border-l border-white/[0.08] pl-4">
          {events.map((e) => {
            const author =
              e.source === 'ai'
                ? labels.authorAi
                : e.actorUserId
                  ? (authorNames.get(e.actorUserId) ?? labels.authorSystem)
                  : labels.authorSystem;
            const text = describe(e);
            return (
              <li key={e.id} data-kind={e.kind}>
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-neutral-400">
                  <span className="font-mono tabular-nums">
                    {formatLocalDateTime(locale, timeZone, e.createdAt)}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{author}</span>
                </div>
                {text && (
                  <p className="mt-1 max-w-[70ch] text-sm leading-relaxed text-neutral-200">
                    {text}
                  </p>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

import type { LeadEventRow } from '@reeltor/db';
import { formatLocalDateTime } from '@/lib/day-range';
import { APP_EYEBROW } from '@/components/app-chrome';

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
  authorNames,
  labels,
  action,
  locale,
  timeZone = 'UTC',
}: {
  events: LeadEventRow[];
  authorNames: Map<string, string>;
  labels: LeadTimelineLabels;
  action: (formData: FormData) => Promise<void>;
  locale: string;
  timeZone?: string;
}) {
  return (
    <section className="mt-10" data-testid="lead-timeline">
      <h3 className={`${APP_EYEBROW} text-sand-200`}>
        {labels.title}
      </h3>
      <form action={action} className="mt-3">
        <textarea
          name="note"
          rows={3}
          maxLength={4000}
          placeholder={labels.placeholder}
          className="block w-full rounded-2xl border border-white/10 bg-white/[0.02] px-4 py-3 text-[14px] leading-relaxed text-neutral-100 placeholder:text-neutral-500 outline-none transition focus:border-sand-300/60 focus:bg-white/[0.04]"
        />
        <div className="mt-2 flex justify-end">
          <button
            type="submit"
            className="rounded-full bg-sand-200 px-5 py-2 text-[13.5px] font-medium text-neutral-950 transition active:scale-[0.98] hover:bg-sand-100"
          >
            {labels.submit}
          </button>
        </div>
      </form>
      {events.length === 0 ? (
        <p className="mt-4 text-[13.5px] text-neutral-400">{labels.empty}</p>
      ) : (
        <ol className="mt-5 space-y-4 border-l border-white/[0.08] pl-4">
          {events.map((e) => {
            const author =
              e.source === 'ai'
                ? labels.authorAi
                : e.actorUserId
                  ? (authorNames.get(e.actorUserId) ?? labels.authorSystem)
                  : labels.authorSystem;
            return (
              <li key={e.id} data-kind={e.kind}>
                <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-neutral-500">
                  {formatLocalDateTime(locale, timeZone, e.createdAt)} · {author}
                </div>
                {e.body && (
                  <p className="mt-1 max-w-[70ch] text-[13.5px] leading-relaxed text-neutral-200">
                    {e.body}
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

import Link from 'next/link';
import { CaretRight, Check } from '@phosphor-icons/react/dist/ssr';
import { APP_EYEBROW } from '@/components/app-chrome';

export interface WorkflowStep {
  href: string;
  label: string;
  done: boolean;
}

/**
 * Three-step setup checklist shown on the listing overview. Completed steps
 * stay visible but ticked so the agent can see progress; once every step is
 * done the panel disappears — a finished listing has nothing to recommend.
 */
export function ListingWorkflowHint({
  labels,
  steps,
}: {
  labels: {
    title: string;
    done: string;
  };
  steps: readonly WorkflowStep[];
}) {
  if (steps.every((s) => s.done)) return null;
  const remaining = steps.filter((s) => !s.done).length;
  return (
    <aside
      className="rounded-xl border border-sand-200/20 bg-sand-200/[0.04] p-4"
      data-testid="listing-workflow-hint"
      data-remaining={remaining}
    >
      <h3 className={`flex items-center justify-between ${APP_EYEBROW} text-sand-200`}>
        <span>{labels.title}</span>
        <span className="tabular-nums text-sand-200/70">
          {steps.length - remaining}/{steps.length}
        </span>
      </h3>
      <ol className="mt-2 -mx-2 divide-y divide-white/[0.05]">
        {steps.map((s, i) => (
          <li key={i}>
            <Link
              href={s.href}
              aria-current={s.done ? undefined : 'step'}
              className={
                'group flex min-h-10 items-center justify-between gap-3 rounded-lg px-2 py-2 text-sm leading-snug transition-colors duration-150 ease-out hover:bg-white/[0.03] ' +
                (s.done
                  ? 'text-neutral-500 hover:text-neutral-300'
                  : 'text-neutral-300 hover:text-neutral-100')
              }
            >
              <span className="flex items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className={
                    'grid h-4 w-4 shrink-0 place-items-center rounded-full border ' +
                    (s.done
                      ? 'border-emerald-400/50 bg-emerald-400/15 text-emerald-300'
                      : 'border-white/15')
                  }
                >
                  {s.done && <Check size={10} weight="bold" />}
                </span>
                <span className={s.done ? 'line-through decoration-white/20' : undefined}>
                  {s.label}
                </span>
                {s.done && <span className="sr-only">· {labels.done}</span>}
              </span>
              {!s.done && (
                <CaretRight
                  size={14}
                  aria-hidden="true"
                  className="shrink-0 text-neutral-400 transition-transform duration-150 ease-out group-hover:translate-x-0.5 group-hover:text-sand-200"
                />
              )}
            </Link>
          </li>
        ))}
      </ol>
    </aside>
  );
}

import { APP_EYEBROW } from '@/components/app-chrome';

/**
 * Manager-facing duplicate candidates + confirm form. Pure server form so it
 * works without JS on a slow link.
 */
export function MergeDuplicates({
  candidates,
  action,
  labels,
}: {
  candidates: Array<{
    id: string;
    label: string;
    score: number;
    reason: string;
  }>;
  action: (formData: FormData) => Promise<void>;
  labels: {
    title: string;
    subtitle: string;
    reasonPhone: string;
    reasonName: string;
    submit: string;
    empty: string;
  };
}) {
  if (candidates.length === 0) {
    return (
      <p
        className="mt-2 text-[13px] text-neutral-500"
        data-testid="merge-duplicates-empty"
      >
        {labels.empty}
      </p>
    );
  }

  return (
    <div
      className="mt-4 rounded-2xl border border-white/[0.06] bg-white/[0.015] px-3 py-3"
      data-testid="merge-duplicates"
    >
      <h3 className={`${APP_EYEBROW} text-neutral-500`}>
        {labels.title}
      </h3>
      <p className="mt-1 text-[12.5px] text-neutral-400">{labels.subtitle}</p>
      <ul className="mt-3 space-y-2">
        {candidates.map((c) => (
          <li
            key={c.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.05] px-3 py-2"
          >
            <div className="min-w-0">
              <div className="truncate text-[13px] text-neutral-100">
                {c.label}
              </div>
              <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-neutral-500">
                {c.reason === 'phone' ? labels.reasonPhone : labels.reasonName}
                {' · '}
                {c.score}
              </div>
            </div>
            <form action={action}>
              <input type="hidden" name="mergedId" value={c.id} />
              <button
                type="submit"
                className="rounded-full border border-sand-300/40 bg-sand-300/[0.08] px-3 py-1 text-[12px] font-medium text-sand-100 transition hover:bg-sand-300/[0.14]"
              >
                {labels.submit}
              </button>
            </form>
          </li>
        ))}
      </ul>
    </div>
  );
}

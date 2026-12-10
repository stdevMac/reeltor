// Route-level loading state for a single conversation thread. Mirrors the
// real layout (back link, header row, alternating message bubbles, composer)
// so the skeleton → data swap doesn't jump.

import { Skeleton } from '../../_components/skeleton';

export default function Loading() {
  return (
    <section aria-hidden="true" className="animate-pulse motion-reduce:animate-none" aria-busy="true">
      <Skeleton className="h-3 w-20 rounded" />
      <header className="mt-6 flex items-center justify-between gap-3">
        <Skeleton className="h-9 w-56 rounded-lg" />
        <div className="flex gap-2">
          <Skeleton className="h-7 w-28 rounded-md" />
          <Skeleton className="h-7 w-24 rounded-md" />
        </div>
      </header>
      <div className="mt-10 space-y-5">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className={i % 2 === 0 ? 'flex justify-start' : 'flex justify-end'}>
            <div
              className="h-12 rounded-2xl bg-surface-elevated"
              style={{ width: `${44 + ((i * 13) % 28)}%` }}
            />
          </div>
        ))}
      </div>
      <div className="mt-10 h-14 rounded-2xl border border-white/[0.08] bg-surface" />
    </section>
  );
}

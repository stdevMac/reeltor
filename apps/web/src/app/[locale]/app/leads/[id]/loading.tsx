// Route-level loading state for the lead detail page — header, preference
// chips, and the matched-listings / activity blocks.

import { Skeleton } from '../../_components/skeleton';

export default function Loading() {
  return (
    <section aria-hidden="true" className="mx-auto max-w-[960px] animate-pulse motion-reduce:animate-none" aria-busy="true">
      <Skeleton className="h-3 w-20 rounded" />
      <header className="mt-6 flex items-center gap-4">
        <Skeleton className="h-12 w-12 rounded-full" />
        <div>
          <Skeleton className="h-7 w-48 rounded-lg" />
          <Skeleton className="mt-2 h-3 w-28 rounded" />
        </div>
      </header>
      <div className="mt-8 flex flex-wrap gap-2">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-7 w-24 rounded-md" />
        ))}
      </div>
      <div className="mt-10 space-y-3">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="rounded-2xl border border-white/[0.08] bg-surface p-5"
          >
            <Skeleton className="h-3 w-40 rounded" />
            <Skeleton className="mt-3 h-3 w-3/4 rounded" />
          </div>
        ))}
      </div>
    </section>
  );
}

// Route-level loading state for the leads page. Matches the lead-row
// shape: header chips, then preference pills.

import { Skeleton } from '../_components/skeleton';

export default function Loading() {
  return (
    <section className="animate-pulse motion-reduce:animate-none" aria-busy="true">
      <header>
        <Skeleton className="h-9 w-32 rounded-lg" />
        <Skeleton className="mt-3 h-3 w-28 rounded" />
      </header>
      <div className="mt-6">
        <Skeleton className="h-10 w-72 rounded-lg" />
      </div>
      <ul className="mt-8 space-y-3" aria-hidden="true">
        {[0, 1, 2, 3, 4].map((i) => (
          <li
            key={i}
            className="rounded-2xl border border-white/[0.08] bg-surface p-5"
          >
            <div className="flex items-center justify-between gap-3">
              <Skeleton className="h-3 w-40 rounded" />
              <Skeleton className="h-3 w-20 rounded" />
            </div>
            <div className="mt-3 flex gap-2">
              <Skeleton className="h-5 w-16 rounded-md" />
              <Skeleton className="h-5 w-24 rounded-md" />
              <Skeleton className="h-5 w-12 rounded-md" />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

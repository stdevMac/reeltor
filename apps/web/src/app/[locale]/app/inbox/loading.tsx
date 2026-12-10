// Route-level loading state shown while inbox queries resolve. The DOM
// shape matches the populated list so the jump from skeleton → real data
// is small. Pure-CSS shimmer keeps it cheap on slow connections.

import { Skeleton } from '../_components/skeleton';

export default function Loading() {
  return (
    <section className="animate-pulse motion-reduce:animate-none" aria-busy="true">
      <header>
        <Skeleton className="h-9 w-40 rounded-lg" />
        <Skeleton className="mt-3 h-3 w-24 rounded" />
      </header>
      <ul className="mt-10 space-y-3" aria-hidden="true">
        {[0, 1, 2, 3, 4].map((i) => (
          <li
            key={i}
            className="rounded-2xl border border-white/[0.08] bg-surface p-5"
          >
            <div className="flex items-center justify-between gap-3">
              <Skeleton className="h-3 w-32 rounded" />
              <Skeleton className="h-3 w-16 rounded" />
            </div>
            <Skeleton className="mt-3 h-3 w-3/4 rounded" />
            <Skeleton className="mt-2 h-3 w-2/3 rounded" />
          </li>
        ))}
      </ul>
    </section>
  );
}

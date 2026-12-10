// Route-level loading state for reports: heading, range pills, KPI tiles,
// then the per-listing owner-report rows.

import { Skeleton } from '../_components/skeleton';

export default function Loading() {
  return (
    <div
      className="mx-auto w-full max-w-5xl animate-pulse motion-reduce:animate-none"
      aria-busy="true"
    >
      <Skeleton className="h-9 w-40 rounded-lg" />
      <Skeleton className="mt-3 h-4 w-72 max-w-full rounded-lg" />
      <div className="mt-6 flex gap-2" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-8 w-20 rounded-lg" />
        ))}
      </div>
      <div className="mt-8 grid gap-4 md:grid-cols-3" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <div key={i} className="rounded-2xl border border-white/[0.08] bg-surface p-6">
            <Skeleton className="h-3 w-24 rounded" />
            <Skeleton className="mt-4 h-8 w-20 rounded-lg" />
          </div>
        ))}
      </div>
      <ul className="mt-8 space-y-3" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <li
            key={i}
            className="flex items-center justify-between gap-4 rounded-2xl border border-white/[0.08] bg-surface p-5"
          >
            <Skeleton className="h-3 w-48 rounded" />
            <Skeleton className="h-8 w-24 rounded-lg" />
          </li>
        ))}
      </ul>
    </div>
  );
}

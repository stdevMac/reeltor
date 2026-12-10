// Route-level loading state for the lead matches page: back link, heading,
// and ranked listing match rows.

import { Skeleton } from '../../../_components/skeleton';

export default function Loading() {
  return (
    <section
      aria-hidden="true"
      aria-busy="true"
      className="mx-auto max-w-[960px] animate-pulse motion-reduce:animate-none"
    >
      <Skeleton className="h-3 w-28 rounded" />
      <header className="mt-6 border-b border-white/[0.08] pb-7">
        <Skeleton className="h-9 w-56 rounded-lg" />
        <Skeleton className="mt-3 h-4 w-72 max-w-full rounded" />
      </header>
      <ul className="mt-10 divide-y divide-white/[0.06] border-y border-white/[0.06]">
        {[0, 1, 2, 3].map((i) => (
          <li key={i} className="py-4">
            <div className="grid grid-cols-[88px_1fr_auto] items-center gap-3 sm:grid-cols-[120px_1fr_auto] sm:gap-5">
              <Skeleton className="aspect-[4/3] w-full rounded-lg" />
              <div>
                <Skeleton className="h-4 w-48 rounded" />
                <Skeleton className="mt-2 h-3 w-24 rounded" />
                <div className="mt-2 flex gap-2">
                  <Skeleton className="h-5 w-16 rounded-md" />
                  <Skeleton className="h-5 w-16 rounded-md" />
                </div>
              </div>
              <div className="flex flex-col items-end gap-2">
                <Skeleton className="h-7 w-24 rounded-md" />
                <Skeleton className="h-7 w-20 rounded-lg" />
              </div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

// Route-level loading state for Settings. Mirrors the section grid so
// the agent sees the same shape resolve, not a different layout.

import { Skeleton } from '../_components/skeleton';

export default function Loading() {
  return (
    <section className="max-w-3xl" aria-busy="true">
      <Skeleton className="h-9 w-44 rounded-lg motion-reduce:animate-none" />
      <Skeleton className="mt-3 h-4 w-72 max-w-full rounded-md motion-reduce:animate-none" />
      <div className="mt-12 space-y-12" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            className="grid grid-cols-1 gap-7 border-t border-white/[0.06] pt-8 md:grid-cols-[200px_1fr] md:gap-12"
          >
            <Skeleton className="h-3 w-24 rounded-md motion-reduce:animate-none" />
            <div className="space-y-4">
              <Skeleton className="h-3 w-20 rounded-md motion-reduce:animate-none" />
              <Skeleton className="h-10 w-full rounded-lg motion-reduce:animate-none" />
              <Skeleton className="h-3 w-2/3 rounded-md motion-reduce:animate-none" />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

// Route-level loading state for the lead import page: back link, heading,
// then the file drop zone and its column-mapping hint.

import { Skeleton } from '../../_components/skeleton';

export default function Loading() {
  return (
    <section className="mx-auto max-w-[640px] animate-pulse motion-reduce:animate-none" aria-busy="true">
      <Skeleton className="h-3 w-24 rounded" />
      <Skeleton className="mt-6 h-9 w-56 rounded-lg" />
      <Skeleton className="mt-3 h-4 w-80 max-w-full rounded" />
      <div className="mt-8" aria-hidden="true">
        <div className="h-40 w-full rounded-2xl border border-dashed border-white/[0.08] bg-surface" />
        <Skeleton className="mt-4 h-3 w-full rounded" />
        <Skeleton className="mt-2 h-3 w-2/3 rounded" />
        <Skeleton className="mt-6 h-10 w-36 rounded-lg" />
      </div>
    </section>
  );
}

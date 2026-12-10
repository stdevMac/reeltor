// Route-level loading state for the invite-acceptance page: a single
// centred card with the brokerage name, the seat note and the accept button.

import { Skeleton } from '../../_components/skeleton';

export default function Loading() {
  return (
    <section
      className="mx-auto max-w-md py-16 motion-reduce:animate-none"
      aria-busy="true"
    >
      <div
        className="rounded-2xl border border-white/[0.08] bg-surface p-8"
        aria-hidden="true"
      >
        <Skeleton className="h-3 w-24 rounded-md motion-reduce:animate-none" />
        <Skeleton className="mt-4 h-8 w-56 max-w-full rounded-lg motion-reduce:animate-none" />
        <Skeleton className="mt-4 h-3 w-full rounded-md motion-reduce:animate-none" />
        <Skeleton className="mt-2 h-3 w-3/4 rounded-md motion-reduce:animate-none" />
        <Skeleton className="mt-8 h-10 w-full rounded-lg motion-reduce:animate-none" />
      </div>
    </section>
  );
}

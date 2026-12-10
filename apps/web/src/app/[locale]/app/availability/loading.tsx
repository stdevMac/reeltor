import { Skeleton } from '../_components/skeleton';

export default function AvailabilityLoading() {
  return (
    <section className="animate-pulse motion-reduce:animate-none space-y-6" aria-busy="true">
      <div>
        <Skeleton className="h-9 w-56" />
        <Skeleton className="mt-2 h-5 w-full max-w-xl" />
      </div>
      <Skeleton className="h-64 rounded-xl" />
      <Skeleton className="h-40 rounded-xl" />
    </section>
  );
}

import { Skeleton } from '../_components/skeleton';

export default function AgendaLoading() {
  return (
    <div className="animate-pulse motion-reduce:animate-none" aria-busy="true">
      <Skeleton className="h-9 w-40 rounded-lg" />
      <div className="mt-6 grid gap-3 md:grid-cols-7">
        {Array.from({ length: 7 }).map((_, i) => (
          <Skeleton key={i} className="h-48 rounded-xl" />
        ))}
      </div>
    </div>
  );
}

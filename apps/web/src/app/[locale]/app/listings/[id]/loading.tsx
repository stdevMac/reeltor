import { Skeleton } from '../../_components/skeleton';

export default function ListingDetailLoading() {
  return (
    <section className="animate-pulse motion-reduce:animate-none" aria-busy="true">
      <Skeleton className="h-8 w-3/4 max-w-md" />
      <Skeleton className="mt-3 h-5 w-48" />
      <div className="mt-8 grid grid-cols-2 gap-3 md:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="aspect-[4/3] rounded-[14px]" />
        ))}
      </div>
      <Skeleton className="mt-8 h-12 w-48 rounded-full" />
    </section>
  );
}

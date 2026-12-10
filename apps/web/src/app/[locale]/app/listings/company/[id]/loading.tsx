import { Skeleton } from '../../../_components/skeleton';

export default function CompanyListingDetailLoading() {
  return (
    <section className="animate-pulse motion-reduce:animate-none" aria-busy="true">
      <Skeleton className="h-4 w-28" />
      <div className="mt-5 space-y-2">
        <Skeleton className="h-8 w-72 max-w-full" />
        <Skeleton className="h-4 w-40" />
      </div>
      <Skeleton className="mt-8 aspect-video w-full max-w-[820px] rounded-2xl" />
      <div className="mt-8 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="aspect-[4/3] w-full rounded-xl" />
        ))}
      </div>
    </section>
  );
}

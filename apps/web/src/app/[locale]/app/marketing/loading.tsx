import { Skeleton } from '../_components/skeleton';

export default function MarketingLoading() {
  return (
    <section className="animate-pulse motion-reduce:animate-none space-y-6" aria-busy="true">
      <div>
        <Skeleton className="h-9 w-48" />
        <Skeleton className="mt-2 h-5 w-72" />
      </div>
      <Skeleton className="h-[280px] rounded-xl" />
      <Skeleton className="h-[420px] rounded-xl" />
    </section>
  );
}

import { Skeleton } from '../../_components/skeleton';

export default function CompanyListingsLoading() {
  return (
    <section className="animate-pulse motion-reduce:animate-none" aria-busy="true">
      <header className="space-y-3">
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-4 w-80 max-w-full" />
        <Skeleton className="h-6 w-28" />
      </header>
      <ul className="mt-8 divide-y divide-white/[0.06] border-y border-white/[0.06]" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <li key={i} className="flex items-center gap-4 py-4">
            <Skeleton className="h-11 w-11 shrink-0 rounded-lg" />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-4 w-48" />
              <Skeleton className="h-3 w-32" />
            </div>
            <Skeleton className="h-5 w-16 rounded-md" />
            <Skeleton className="h-4 w-24" />
          </li>
        ))}
      </ul>
    </section>
  );
}

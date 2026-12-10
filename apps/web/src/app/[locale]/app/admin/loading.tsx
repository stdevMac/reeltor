import { Skeleton } from '../_components/skeleton';

export default function AdminOverviewLoading() {
  return (
    <div aria-busy="true">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <Skeleton className="h-8 w-44 rounded-lg motion-reduce:animate-none" />
        <Skeleton className="h-8 w-64 rounded-lg motion-reduce:animate-none" />
      </div>
      {[0, 1, 2].map((section) => (
        <div key={section} className="mt-8" aria-hidden="true">
          <Skeleton className="mb-3 h-4 w-32 rounded-md motion-reduce:animate-none" />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[0, 1, 2, 3].map((card) => (
              <Skeleton
                key={card}
                className="h-24 rounded-xl border border-white/[0.08] motion-reduce:animate-none"
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

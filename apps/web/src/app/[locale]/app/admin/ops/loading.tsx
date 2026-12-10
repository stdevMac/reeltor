import { Skeleton } from '../../_components/skeleton';

export default function AdminOpsLoading() {
  return (
    <div aria-busy="true">
      <Skeleton className="mb-6 h-8 w-36 rounded-lg motion-reduce:animate-none" />
      <Skeleton className="mb-8 h-28 w-full rounded-xl border border-white/[0.08] motion-reduce:animate-none" />
      <div className="mb-8 grid grid-cols-1 gap-3 sm:grid-cols-3" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <Skeleton
            key={i}
            className="h-24 rounded-xl border border-white/[0.08] motion-reduce:animate-none"
          />
        ))}
      </div>
      <div className="space-y-8" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <div key={i} className="space-y-3">
            <Skeleton className="h-5 w-40 rounded-md motion-reduce:animate-none" />
            <Skeleton className="h-44 w-full rounded-xl border border-white/[0.08] motion-reduce:animate-none" />
          </div>
        ))}
      </div>
    </div>
  );
}

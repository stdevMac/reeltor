import { Skeleton } from '../../../_components/skeleton';

export default function AdminUserDetailLoading() {
  return (
    <div aria-busy="true">
      <Skeleton className="mb-1 h-7 w-64 max-w-full rounded-lg motion-reduce:animate-none" />
      <Skeleton className="mb-6 h-4 w-80 max-w-full rounded-md motion-reduce:animate-none" />
      <div className="grid gap-4 lg:grid-cols-2" aria-hidden="true">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton
            key={i}
            className="h-52 rounded-2xl border border-white/[0.08] motion-reduce:animate-none"
          />
        ))}
      </div>
    </div>
  );
}

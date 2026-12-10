import { Skeleton } from '../../_components/skeleton';

export default function AdminUsersLoading() {
  return (
    <div aria-busy="true">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <Skeleton className="h-8 w-28 rounded-lg motion-reduce:animate-none" />
        <Skeleton className="h-4 w-16 rounded-md motion-reduce:animate-none" />
      </div>
      <div className="mb-4 flex flex-wrap gap-2" aria-hidden="true">
        <Skeleton className="h-10 w-full rounded-lg sm:w-72 motion-reduce:animate-none" />
        <Skeleton className="h-10 w-24 rounded-lg motion-reduce:animate-none" />
      </div>
      <Skeleton
        aria-hidden="true"
        className="h-96 w-full rounded-xl border border-white/[0.08] motion-reduce:animate-none"
      />
    </div>
  );
}

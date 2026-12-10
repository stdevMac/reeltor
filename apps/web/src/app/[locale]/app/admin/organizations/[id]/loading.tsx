import { Skeleton } from '../../../_components/skeleton';

export default function AdminOrganizationDetailLoading() {
  return (
    <div aria-busy="true">
      <Skeleton className="mb-1 h-7 w-56 max-w-full rounded-lg motion-reduce:animate-none" />
      <Skeleton className="mb-6 h-4 w-72 max-w-full rounded-md motion-reduce:animate-none" />
      <div className="grid gap-4 lg:grid-cols-2" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <Skeleton
            key={i}
            className="h-52 rounded-2xl border border-white/[0.08] motion-reduce:animate-none"
          />
        ))}
      </div>
    </div>
  );
}

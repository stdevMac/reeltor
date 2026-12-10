import { Skeleton } from '../../_components/skeleton';

export default function InterviewLoading() {
  return (
    <section
      className="animate-pulse motion-reduce:animate-none mx-auto flex w-full max-w-xl flex-col gap-6 px-4 py-10"
      aria-busy="true"
    >
      <div className="space-y-3">
        <Skeleton className="h-1 w-full rounded-full" />
        <Skeleton className="mx-auto h-4 w-14" />
      </div>
      <div>
        <Skeleton className="h-9 w-72" />
        <Skeleton className="mt-2 h-5 w-80" />
      </div>
      <div className="space-y-3 pt-2">
        <Skeleton className="h-6 w-64" />
        <Skeleton className="h-11 w-full" />
        <div className="flex justify-end pt-3">
          <Skeleton className="h-10 w-28" />
        </div>
      </div>
    </section>
  );
}

import { Skeleton } from '../../../_components/skeleton';

export default function BulkImportLoading() {
  return (
    <section className="mx-auto w-full max-w-3xl space-y-8 px-4 py-8 animate-pulse motion-reduce:animate-none" aria-busy="true">
      <header className="space-y-2">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </header>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Skeleton className="h-10 flex-1 rounded-lg" />
        <Skeleton className="h-10 w-32 rounded-lg" />
      </div>
      <div className="space-y-3 border-t border-white/[0.08] pt-6">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-28 w-full rounded-2xl" />
      </div>
    </section>
  );
}

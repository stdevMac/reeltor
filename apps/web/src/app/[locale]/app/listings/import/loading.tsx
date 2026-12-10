import { Skeleton } from '../../_components/skeleton';

export default function ListingsImportLoading() {
  return (
    <section className="mx-auto w-full max-w-3xl space-y-6 px-4 py-8 animate-pulse motion-reduce:animate-none" aria-busy="true">
      <Skeleton className="h-8 w-56" />
      <Skeleton className="h-4 w-80 max-w-full" />
      <Skeleton className="h-36 w-full rounded-2xl" />
    </section>
  );
}

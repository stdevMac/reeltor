import { Skeleton } from '../_components/skeleton';

export default function WhatsAppLoading() {
  return (
    <section className="animate-pulse motion-reduce:animate-none max-w-2xl" aria-busy="true">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="mt-2 h-5 w-80" />
      <Skeleton className="mt-8 h-64 rounded-[18px]" />
    </section>
  );
}

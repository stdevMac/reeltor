import { Skeleton } from '../_components/skeleton';

export default function WhatsAppLoading() {
  return (
    <section className="max-w-2xl motion-reduce:animate-none" aria-busy="true">
      <Skeleton className="h-8 w-48 rounded-lg motion-reduce:animate-none" />
      <Skeleton className="mt-2 h-5 w-80 max-w-full rounded-md motion-reduce:animate-none" />
      <Skeleton className="mt-8 h-64 rounded-2xl motion-reduce:animate-none" />
    </section>
  );
}

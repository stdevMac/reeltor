import { Skeleton } from '../../_components/skeleton';

export default function SettingsIntegrationsLoading() {
  return (
    <section className="max-w-[920px]" aria-busy="true">
      <Skeleton className="h-5 w-32 rounded-md motion-reduce:animate-none" />
      <div className="mt-5 space-y-2">
        <Skeleton className="h-3 w-28 rounded-md motion-reduce:animate-none" />
        <Skeleton className="h-8 w-64 max-w-full rounded-lg motion-reduce:animate-none" />
        <Skeleton className="h-4 w-full max-w-xl rounded-md motion-reduce:animate-none" />
      </div>
      <div className="mt-8 space-y-6" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <Skeleton
            key={i}
            className="h-44 w-full rounded-2xl border border-white/[0.08] motion-reduce:animate-none"
          />
        ))}
      </div>
    </section>
  );
}

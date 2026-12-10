import { Skeleton } from '../_components/skeleton';

export default function OnboardingLoading() {
  return (
    <section className="animate-pulse motion-reduce:animate-none mx-auto w-full max-w-2xl" aria-busy="true">
      <Skeleton className="h-4 w-24" />
      <Skeleton className="mt-2 h-10 w-72" />
      <Skeleton className="mt-3 h-5 w-96" />
      <div className="mt-10 space-y-7">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i}>
            <Skeleton className="h-3 w-28" />
            <Skeleton className="mt-2 h-10 w-full" />
          </div>
        ))}
      </div>
    </section>
  );
}

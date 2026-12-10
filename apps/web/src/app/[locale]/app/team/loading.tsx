// Route-level loading state for the Team page. Mirrors the management view's
// shape (heading, six pool tiles, roster rows with cap-grid skeleton, invite)
// so the manager sees the same layout resolve rather than a flash of a different
// one. RESP-01: no fixed w-96; pool is 2-col / sm:3-col like the live page.

import { Skeleton } from '../_components/skeleton';

export default function TeamLoading() {
  return (
    <section data-testid="team-loading" className="animate-pulse motion-reduce:animate-none max-w-4xl" aria-busy="true">
      <Skeleton className="h-9 w-40 max-w-full" />
      <Skeleton className="mt-2 h-4 w-full max-w-md" />

      {/* Pool tiles — six credit kinds, same grid as the live page. */}
      <div
        data-testid="team-loading-pool"
        className="mt-10 grid grid-cols-2 gap-3 sm:grid-cols-3 md:gap-4"
      >
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} data-testid="team-loading-pool-tile">
            <Skeleton className="h-[108px] rounded-[18px]" />
          </div>
        ))}
      </div>

      {/* Members roster — stacked rows matching MemberRow (identity + cap grid). */}
      <div data-testid="team-loading-roster" className="mt-10">
        <Skeleton className="h-5 w-32 max-w-full" />
        <div className="mt-4 divide-y divide-white/[0.05] border-y border-white/[0.05]">
          {Array.from({ length: 3 }).map((_, i) => (
            <div
              key={i}
              data-testid="team-loading-member"
              className="flex flex-col gap-4 py-5 lg:flex-row lg:items-start lg:justify-between"
            >
              <div className="min-w-0 space-y-2 lg:max-w-[40%]">
                <Skeleton className="h-4 w-2/3 max-w-[12rem]" />
                <Skeleton className="h-3 w-full max-w-[16rem]" />
                <Skeleton className="h-3 w-3/4 max-w-[14rem]" />
              </div>
              <div className="min-w-0 w-full space-y-2 sm:min-w-[16rem] lg:min-w-[20rem] lg:w-auto">
                <Skeleton className="h-8 w-full max-w-[140px]" />
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <Skeleton className="h-9" />
                  <Skeleton className="h-9" />
                  <Skeleton className="h-9" />
                  <Skeleton className="col-span-2 h-9 sm:col-span-1" />
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Invite card */}
      <div className="mt-10">
        <Skeleton className="h-[180px] w-full rounded-[24px]" />
      </div>
    </section>
  );
}

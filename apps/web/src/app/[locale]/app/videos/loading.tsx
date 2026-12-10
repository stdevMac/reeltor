// Route-level loading state for the video gallery. The DOM shape mirrors the
// populated 3-col card grid so the skeleton → data swap barely shifts. Pure-CSS
// tints keep it cheap on slow connections; no animation = no reduced-motion fuss.

export default function Loading() {
  return (
    <div className="animate-pulse motion-reduce:animate-none" aria-busy="true">
      <div className="mb-6 h-8 w-44 rounded-md bg-white/[0.05]" />
      {/* Filter pill skeleton */}
      <div className="mb-8 flex gap-2">
        {[40, 32, 44, 32].map((w, i) => (
          <span
            key={i}
            className={`h-7 rounded-full bg-white/[0.04]`}
            style={{ width: `${w * 4}px` }}
          />
        ))}
      </div>
      <div
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
        aria-hidden="true"
      >
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div
            key={i}
            className="rounded-xl border border-white/[0.04] bg-white/[0.01] p-4"
          >
            <div className="mb-3 flex items-center justify-between">
              <span className="h-4 w-16 rounded-full bg-white/[0.05]" />
              <span className="h-3 w-10 rounded-full bg-white/[0.04]" />
            </div>
            <div className="aspect-video w-full rounded-lg bg-white/[0.03]" />
            <div className="mt-3 h-3 w-3/4 rounded-full bg-white/[0.04]" />
            <div className="mt-2 h-3 w-1/2 rounded-full bg-white/[0.03]" />
          </div>
        ))}
      </div>
    </div>
  );
}

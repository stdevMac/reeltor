// Route-level loading state shown while inbox queries resolve. The DOM
// shape matches the populated list so the jump from skeleton → real data
// is small. Pure-CSS shimmer keeps it cheap on slow connections.

export default function Loading() {
  return (
    <section className="animate-pulse motion-reduce:animate-none" aria-busy="true">
      <header>
        <div className="h-9 w-40 rounded-md bg-white/[0.05]" />
        <div className="mt-3 h-3 w-24 rounded-full bg-white/[0.04]" />
      </header>
      <ul className="mt-10 space-y-3" aria-hidden="true">
        {[0, 1, 2, 3, 4].map((i) => (
          <li
            key={i}
            className="rounded-2xl border border-white/[0.04] bg-white/[0.01] p-5"
          >
            <div className="flex items-center justify-between gap-3">
              <span className="h-3 w-32 rounded-full bg-white/[0.05]" />
              <span className="h-3 w-16 rounded-full bg-white/[0.04]" />
            </div>
            <div className="mt-3 h-3 w-3/4 rounded-full bg-white/[0.04]" />
            <div className="mt-2 h-3 w-2/3 rounded-full bg-white/[0.03]" />
          </li>
        ))}
      </ul>
    </section>
  );
}

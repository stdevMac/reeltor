// Route-level loading state for the leads page. Matches the lead-row
// shape: header chips, then preference pills.

export default function Loading() {
  return (
    <section className="animate-pulse motion-reduce:animate-none" aria-busy="true">
      <header>
        <div className="h-9 w-32 rounded-md bg-white/[0.05]" />
        <div className="mt-3 h-3 w-28 rounded-full bg-white/[0.04]" />
      </header>
      <div className="mt-6">
        <div className="h-9 w-72 rounded-full bg-white/[0.03]" />
      </div>
      <ul className="mt-8 space-y-3" aria-hidden="true">
        {[0, 1, 2, 3, 4].map((i) => (
          <li
            key={i}
            className="rounded-2xl border border-white/[0.04] bg-white/[0.01] p-5"
          >
            <div className="flex items-center justify-between gap-3">
              <span className="h-3 w-40 rounded-full bg-white/[0.05]" />
              <span className="h-3 w-20 rounded-full bg-white/[0.04]" />
            </div>
            <div className="mt-3 flex gap-2">
              <span className="h-5 w-16 rounded-full bg-white/[0.04]" />
              <span className="h-5 w-24 rounded-full bg-white/[0.04]" />
              <span className="h-5 w-12 rounded-full bg-white/[0.04]" />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

// Route-level loading state for reports: heading, range pills, KPI tiles,
// then the per-listing owner-report rows.

export default function Loading() {
  return (
    <div
      className="mx-auto w-full max-w-5xl animate-pulse motion-reduce:animate-none"
      aria-busy="true"
    >
      <div className="h-9 w-40 rounded-md bg-white/[0.05]" />
      <div className="mt-3 h-3 w-72 max-w-full rounded-full bg-white/[0.04]" />
      <div className="mt-6 flex gap-2" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <span key={i} className="h-8 w-20 rounded-full bg-white/[0.04]" />
        ))}
      </div>
      <div className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="rounded-2xl border border-white/[0.04] bg-white/[0.01] p-5">
            <div className="h-3 w-20 rounded-full bg-white/[0.04]" />
            <div className="mt-4 h-8 w-16 rounded-md bg-white/[0.06]" />
          </div>
        ))}
      </div>
      <ul className="mt-10 space-y-3" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <li
            key={i}
            className="flex items-center justify-between gap-4 rounded-2xl border border-white/[0.04] bg-white/[0.01] p-5"
          >
            <span className="h-3 w-48 rounded-full bg-white/[0.05]" />
            <span className="h-8 w-24 rounded-full bg-white/[0.04]" />
          </li>
        ))}
      </ul>
    </div>
  );
}

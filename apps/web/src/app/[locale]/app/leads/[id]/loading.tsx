// Route-level loading state for the lead detail page — header, preference
// chips, and the matched-listings / activity blocks.

export default function Loading() {
  return (
    <section aria-hidden="true" className="animate-pulse motion-reduce:animate-none" aria-busy="true">
      <div className="h-3 w-20 rounded-full bg-white/[0.04]" />
      <header className="mt-6 flex items-center gap-4">
        <span className="h-12 w-12 rounded-full bg-white/[0.05]" />
        <div>
          <div className="h-7 w-48 rounded-md bg-white/[0.05]" />
          <div className="mt-2 h-3 w-28 rounded-full bg-white/[0.04]" />
        </div>
      </header>
      <div className="mt-8 flex flex-wrap gap-2">
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className="h-7 w-24 rounded-full bg-white/[0.04]" />
        ))}
      </div>
      <div className="mt-10 space-y-3">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="rounded-2xl border border-white/[0.04] bg-white/[0.01] p-5"
          >
            <div className="h-3 w-40 rounded-full bg-white/[0.05]" />
            <div className="mt-3 h-3 w-3/4 rounded-full bg-white/[0.04]" />
          </div>
        ))}
      </div>
    </section>
  );
}

// Route-level loading state for a single conversation thread. Mirrors the
// real layout (back link, header row, alternating message bubbles, composer)
// so the skeleton → data swap doesn't jump.

export default function Loading() {
  return (
    <section aria-hidden="true" className="animate-pulse motion-reduce:animate-none" aria-busy="true">
      <div className="h-3 w-20 rounded-full bg-white/[0.04]" />
      <header className="mt-6 flex items-center justify-between gap-3">
        <div className="h-9 w-56 rounded-md bg-white/[0.05]" />
        <div className="flex gap-2">
          <span className="h-7 w-28 rounded-full bg-white/[0.04]" />
          <span className="h-7 w-24 rounded-full bg-white/[0.04]" />
        </div>
      </header>
      <div className="mt-10 space-y-5">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className={i % 2 === 0 ? 'flex justify-start' : 'flex justify-end'}>
            <div
              className="h-12 rounded-2xl bg-white/[0.04]"
              style={{ width: `${44 + ((i * 13) % 28)}%` }}
            />
          </div>
        ))}
      </div>
      <div className="mt-10 h-12 rounded-2xl border border-white/[0.04] bg-white/[0.02]" />
    </section>
  );
}

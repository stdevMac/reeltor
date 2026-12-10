// Route-level loading state for Settings. Mirrors the section grid so
// the agent sees the same shape resolve, not a different layout.

export default function Loading() {
  return (
    <section className="animate-pulse motion-reduce:animate-none max-w-3xl" aria-busy="true">
      <div className="h-9 w-44 rounded-md bg-white/[0.05]" />
      <div className="mt-3 h-3 w-72 rounded-full bg-white/[0.04]" />
      <div className="mt-12 space-y-12" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            className="grid grid-cols-1 gap-7 border-t border-white/[0.06] pt-8 md:grid-cols-[200px_1fr] md:gap-12"
          >
            <div className="h-3 w-24 rounded-full bg-white/[0.06]" />
            <div className="space-y-4">
              <div className="h-3 w-20 rounded-full bg-white/[0.04]" />
              <div className="h-9 w-full rounded-md bg-white/[0.02]" />
              <div className="h-3 w-2/3 rounded-full bg-white/[0.03]" />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

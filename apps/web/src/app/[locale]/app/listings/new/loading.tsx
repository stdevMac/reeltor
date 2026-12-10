// Route-level loading state for the new-listing page: back link, heading,
// then the two import cards (URL paste, flyer) stacked above the form.

export default function Loading() {
  return (
    <section className="animate-pulse motion-reduce:animate-none" aria-busy="true">
      <div className="h-3 w-24 rounded-full bg-white/[0.04]" />
      <div className="mt-6 h-9 w-56 rounded-md bg-white/[0.05]" />
      <div className="mt-3 h-3 w-72 max-w-full rounded-full bg-white/[0.04]" />
      <div className="mt-10 max-w-[680px] space-y-5" aria-hidden="true">
        {[0, 1].map((i) => (
          <div key={i} className="rounded-2xl border border-white/[0.04] bg-white/[0.01] p-6">
            <div className="h-3 w-40 rounded-full bg-white/[0.05]" />
            <div className="mt-3 h-3 w-full rounded-full bg-white/[0.03]" />
            <div className="mt-5 h-11 w-full rounded-xl bg-white/[0.04]" />
          </div>
        ))}
        <div className="h-3 w-32 rounded-full bg-white/[0.04]" />
        {[0, 1, 2, 3].map((i) => (
          <div key={i}>
            <div className="h-3 w-24 rounded-full bg-white/[0.04]" />
            <div className="mt-2 h-11 w-full rounded-xl bg-white/[0.03]" />
          </div>
        ))}
      </div>
    </section>
  );
}

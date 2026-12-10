// Route-level loading state for the invite-acceptance page: a single
// centred card with the brokerage name, the seat note and the accept button.

export default function Loading() {
  return (
    <section
      className="mx-auto max-w-md animate-pulse py-16 motion-reduce:animate-none"
      aria-busy="true"
    >
      <div className="rounded-2xl border border-white/[0.04] bg-white/[0.01] p-8" aria-hidden="true">
        <div className="h-3 w-24 rounded-full bg-white/[0.04]" />
        <div className="mt-4 h-8 w-56 max-w-full rounded-md bg-white/[0.06]" />
        <div className="mt-4 h-3 w-full rounded-full bg-white/[0.03]" />
        <div className="mt-2 h-3 w-3/4 rounded-full bg-white/[0.03]" />
        <div className="mt-8 h-11 w-full rounded-full bg-white/[0.05]" />
      </div>
    </section>
  );
}

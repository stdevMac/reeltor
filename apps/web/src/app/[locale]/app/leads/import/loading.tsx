// Route-level loading state for the lead import page: back link, heading,
// then the file drop zone and its column-mapping hint.

export default function Loading() {
  return (
    <section className="animate-pulse motion-reduce:animate-none" aria-busy="true">
      <div className="h-3 w-24 rounded-full bg-white/[0.04]" />
      <div className="mt-6 h-9 w-56 rounded-md bg-white/[0.05]" />
      <div className="mt-3 h-3 w-80 max-w-full rounded-full bg-white/[0.04]" />
      <div className="mt-10 max-w-[680px]" aria-hidden="true">
        <div className="h-40 w-full rounded-2xl border border-dashed border-white/[0.08] bg-white/[0.01]" />
        <div className="mt-4 h-3 w-full rounded-full bg-white/[0.03]" />
        <div className="mt-2 h-3 w-2/3 rounded-full bg-white/[0.03]" />
        <div className="mt-8 h-11 w-40 rounded-full bg-white/[0.05]" />
      </div>
    </section>
  );
}

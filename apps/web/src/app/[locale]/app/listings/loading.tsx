// Route-level loading state for the listings index. Mirrors the listing
// row layout: address + status pill + price.

export default function Loading() {
  return (
    <section className="animate-pulse motion-reduce:animate-none" aria-busy="true">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="h-9 w-32 rounded-md bg-white/[0.05]" />
          <div className="mt-3 h-3 w-20 rounded-full bg-white/[0.04]" />
        </div>
        <div className="h-9 w-32 rounded-full bg-white/[0.05]" />
      </header>
      <ul className="mt-10 divide-y divide-white/[0.05] border-y border-white/[0.05]" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <li
            key={i}
            className="grid grid-cols-[1fr_auto_auto] items-center gap-6 py-5"
          >
            <div>
              <span className="block h-3 w-48 rounded-full bg-white/[0.05]" />
              <span className="mt-2 block h-3 w-24 rounded-full bg-white/[0.03]" />
            </div>
            <span className="h-5 w-16 rounded-full bg-white/[0.04]" />
            <span className="h-3 w-20 rounded-full bg-white/[0.04]" />
          </li>
        ))}
      </ul>
    </section>
  );
}

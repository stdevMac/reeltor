export default function AgendaLoading() {
  return (
    <div className="animate-pulse">
      <div className="h-9 w-40 rounded bg-white/[0.05]" />
      <div className="mt-6 grid gap-3 md:grid-cols-7">
        {Array.from({ length: 7 }).map((_, i) => (
          <div key={i} className="h-48 rounded-[16px] bg-white/[0.03]" />
        ))}
      </div>
    </div>
  );
}

// Route-level loading state for a single video. Matches the centered column of
// the result/progress views (header → framed 16:9 player → action row) so the
// jump to real content is small whether the video is still rendering or ready.

export default function Loading() {
  return (
    <div className="animate-pulse motion-reduce:animate-none mx-auto max-w-2xl py-8" aria-hidden="true" aria-busy="true">
      <div className="h-7 w-2/3 rounded-md bg-white/[0.05]" />
      <div className="mt-5 aspect-video w-full rounded-xl border border-white/[0.04] bg-white/[0.02]" />
      <div className="mt-3 h-3 w-28 rounded-full bg-white/[0.04]" />
      <div className="mt-5 flex flex-wrap gap-2">
        {[0, 1, 2, 3].map((i) => (
          <span
            key={i}
            className="h-8 w-24 rounded-full border border-white/[0.06] bg-white/[0.02]"
          />
        ))}
      </div>
    </div>
  );
}

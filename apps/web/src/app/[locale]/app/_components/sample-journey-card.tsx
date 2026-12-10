import Link from 'next/link';
import { PlayCircle } from '@phosphor-icons/react/dist/ssr';
import type { SamplePreview } from '@/lib/sample-preview';

export function SampleJourneyCard({ sample, labels, createHref }: {
  sample: SamplePreview;
  labels: { badge: string; title: string; body: string; watch: string; create: string };
  createHref?: string;
}) {
  return (
    <aside className="overflow-hidden rounded-[24px] border border-sand-300/20 bg-sand-300/[0.035] sm:grid sm:grid-cols-[minmax(180px,0.8fr)_1.2fr]">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={sample.coverUrl} alt="" className="aspect-[16/9] h-full min-h-[180px] w-full object-cover" />
      <div className="flex flex-col items-start justify-center p-5 sm:p-7">
        <span className="rounded-full border border-sand-300/25 px-2.5 py-1 text-[11px] font-medium text-sand-100">
          {labels.badge}
        </span>
        <h2 className="font-display mt-4 text-[22px] font-semibold tracking-tight text-neutral-50">{labels.title}</h2>
        <p className="mt-2 max-w-[48ch] text-[13.5px] leading-relaxed text-neutral-300">{labels.body}</p>
        <div className="mt-5 flex flex-wrap gap-3">
          <Link href={sample.videoHref} className="inline-flex items-center gap-2 rounded-full border border-sand-200/30 px-4 py-2 text-[13px] font-medium text-sand-100 transition hover:bg-sand-200/10 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-200/60">
            <PlayCircle size={18} weight="fill" aria-hidden="true" /> {labels.watch}
          </Link>
          {createHref && <Link href={createHref} className="inline-flex items-center rounded-full px-3 py-2 text-[13px] font-medium text-neutral-300 underline-offset-4 transition hover:text-neutral-50 hover:underline active:scale-[0.98]">{labels.create}</Link>}
        </div>
      </div>
    </aside>
  );
}

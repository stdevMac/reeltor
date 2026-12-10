import Link from 'next/link';
import { PlayCircle } from '@phosphor-icons/react/dist/ssr';
import { APP_BTN_GHOST, APP_BTN_SECONDARY } from '@/components/app-chrome';
import type { SamplePreview } from '@/lib/sample-preview';

export function SampleJourneyCard({ sample, labels, createHref }: {
  sample: SamplePreview;
  labels: { badge: string; title: string; body: string; watch: string; create: string };
  createHref?: string;
}) {
  return (
    <aside className="overflow-hidden rounded-2xl border border-sand-300/20 bg-surface sm:grid sm:grid-cols-[minmax(180px,0.8fr)_1.2fr]">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={sample.coverUrl} alt="" className="aspect-[16/9] h-full min-h-[180px] w-full object-cover" />
      <div className="flex flex-col items-start justify-center p-5 sm:p-7">
        <span className="inline-flex items-center rounded-md border border-sand-300/25 bg-surface-elevated px-2.5 py-1 text-xs font-medium text-sand-100">
          {labels.badge}
        </span>
        <h2 className="font-display mt-4 text-xl font-semibold tracking-tight text-neutral-50 md:text-2xl">{labels.title}</h2>
        <p className="mt-2 max-w-[48ch] text-sm leading-relaxed text-neutral-300">{labels.body}</p>
        <div className="mt-5 flex flex-wrap gap-3">
          <Link
            href={sample.videoHref}
            className={`${APP_BTN_SECONDARY} border-sand-300/30 text-sand-100 hover:border-sand-300/50 hover:bg-sand-300/10`}
          >
            <PlayCircle size={18} weight="fill" aria-hidden="true" /> {labels.watch}
          </Link>
          {createHref && (
            <Link href={createHref} className={APP_BTN_GHOST}>
              {labels.create}
            </Link>
          )}
        </div>
      </div>
    </aside>
  );
}

import type { ReactNode } from 'react';
import { APP_BADGE, APP_CARD, APP_EYEBROW } from '@/components/app-chrome';

export interface ResumenLabels {
  statsTitle: string;
  photosLabel: string;
  videoLabel: string;
  leadsLabel: string;
  viewsLabel: string;
  noVideo: string;
  videoReady: string;
  videoRendering: string;
  videoFailed: string;
}

export function ResumenPanel({
  coverUrl,
  headline,
  priceLabel,
  statusLabel,
  photoCount,
  videoStatus,
  leadsCount,
  viewsCount,
  hideStats = false,
  labels,
}: {
  coverUrl: string | null;
  headline: string;
  priceLabel: string | null;
  statusLabel: string;
  photoCount: number;
  videoStatus: 'none' | 'ready' | 'rendering' | 'failed';
  leadsCount: number;
  viewsCount: number | null;
  hideStats?: boolean;
  labels: ResumenLabels;
}) {
  const videoText =
    videoStatus === 'ready' ? labels.videoReady
    : videoStatus === 'rendering' ? labels.videoRendering
    : videoStatus === 'failed' ? labels.videoFailed
    : labels.noVideo;

  return (
    <div className={hideStats ? 'max-w-[720px]' : 'grid grid-cols-1 gap-6 md:grid-cols-[1.4fr_1fr]'}>
      <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-surface">
        {coverUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={coverUrl} alt={headline} className="aspect-[16/10] w-full object-cover" />
        ) : (
          <div className="flex aspect-[16/10] items-center justify-center font-mono text-xs text-neutral-500">—</div>
        )}
        <div className="p-5">
          <h2 className="font-display text-xl font-semibold tracking-tight text-neutral-50">{headline}</h2>
          <div className="mt-2 flex items-center gap-3">
            {priceLabel && <span className="font-mono text-sm tabular-nums text-sand-100">{priceLabel}</span>}
            <span className={`${APP_BADGE} text-neutral-300`}>
              {statusLabel}
            </span>
          </div>
        </div>
      </div>

      {!hideStats && <div className={`${APP_CARD} p-5`}>
        <h3 className={`${APP_EYEBROW} text-sand-200`}>{labels.statsTitle}</h3>
        <dl className="mt-4 grid grid-cols-2 gap-4">
          <Stat label={labels.photosLabel} value={String(photoCount)} />
          <Stat label={labels.videoLabel} value={videoText} />
          <Stat label={labels.leadsLabel} value={String(leadsCount)} />
          <Stat label={labels.viewsLabel} value={viewsCount === null ? '—' : String(viewsCount)} />
        </dl>
      </div>}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt className={`${APP_EYEBROW} text-neutral-400`}>{label}</dt>
      <dd className="mt-1 text-lg font-semibold tabular-nums text-neutral-100">{value}</dd>
    </div>
  );
}

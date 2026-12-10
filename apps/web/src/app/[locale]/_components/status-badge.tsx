// CONS-2 / VIS-3: a single StatusBadge component used everywhere a
// listing status appears (private app list, public profile list,
// public listing detail). Previously two component trees rendered the
// same data with different palettes + casing; this consolidates the
// visual treatment and adds an icon so status is communicated by
// more than color tint alone (VIS-3 — color-only differentiation
// fails color-blind users).

import type { ListingStatus } from '@reeltor/listings';

const PALETTE: Record<ListingStatus, string> = {
  active: 'border-sand-300/50 bg-sand-300/[0.10] text-sand-50',
  pending: 'border-white/20 bg-white/[0.05] text-neutral-50',
  draft: 'border-dashed border-white/25 bg-transparent text-neutral-300',
  held: 'border-white/15 bg-white/[0.03] text-neutral-200',
  sold: 'border-white/10 bg-white/[0.02] text-neutral-400',
  rented: 'border-white/10 bg-white/[0.02] text-neutral-400',
};

const ICON: Record<ListingStatus, string> = {
  active: '●',
  pending: '◐',
  draft: '✎',
  held: '⏸',
  sold: '✕',
  rented: '✕',
};

const SIZE_CLS = {
  sm: 'px-2.5 py-0.5 text-[10.5px]',
  md: 'px-3 py-1 text-[11px]',
} as const;

// E5: additive tone axis so non-listing status pills (video pipeline
// state, lead temperature) can reuse this one badge instead of
// hand-rolling their own. Tones are semantic; the palettes are lifted
// verbatim from the pills they replace so the migration is visually
// conservative. Rose (not red-500) is the app's error hue, matching
// .surface-error in globals.css.
export type StatusTone = 'accent' | 'success' | 'progress' | 'danger' | 'neutral';

const TONE_PALETTE: Record<StatusTone, string> = {
  accent: 'border-sand-300/40 bg-sand-300/[0.06] text-sand-100',
  success: 'border-emerald-500/30 bg-emerald-500/[0.08] text-emerald-200',
  progress: 'border-amber-400/40 bg-amber-400/[0.08] text-amber-100',
  danger: 'border-rose-400/45 bg-rose-400/[0.08] text-rose-100',
  neutral: 'border-white/10 bg-white/[0.02] text-neutral-400',
};

const TONE_ICON: Record<StatusTone, string> = {
  accent: '●',
  success: '●',
  progress: '◐',
  danger: '✕',
  neutral: '○',
};

type StatusBadgeProps = {
  label: string;
  size?: 'sm' | 'md';
  className?: string;
  /** Override the tone's default glyph (e.g. '▲' for a hot lead). */
  icon?: string;
  /** Forwarded as data-testid so migrated pills keep their test hooks. */
  testId?: string;
} & (
  | { status: ListingStatus; tone?: undefined }
  | { tone: StatusTone; status?: undefined }
);

export function StatusBadge({
  status,
  tone,
  label,
  size = 'sm',
  className = '',
  icon,
  testId,
}: StatusBadgeProps) {
  const palette = tone ? TONE_PALETTE[tone] : PALETTE[status];
  const glyph = icon ?? (tone ? TONE_ICON[tone] : ICON[status]);
  return (
    <span
      data-testid={testId}
      className={
        'inline-flex items-center gap-1.5 rounded-full border font-mono uppercase tracking-[0.16em] ' +
        SIZE_CLS[size] +
        ' ' +
        palette +
        (className ? ' ' + className : '')
      }
    >
      <span aria-hidden="true" className="text-[10px] leading-none">
        {glyph}
      </span>
      {label}
    </span>
  );
}

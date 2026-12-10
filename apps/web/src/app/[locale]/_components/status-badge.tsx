import type { ReactNode } from 'react';
import {
  Check,
  Circle,
  CircleHalf,
  Flame,
  Pause,
  PencilSimple,
  WarningCircle,
  X,
} from '@phosphor-icons/react/dist/ssr';
import type { ListingStatus } from '@reeltor/listings';

const PALETTE: Record<ListingStatus, string> = {
  active: 'border-sand-300/45 bg-sand-300/10 text-sand-100',
  pending: 'border-white/20 bg-surface-elevated text-neutral-100',
  draft: 'border-dashed border-white/25 bg-transparent text-neutral-300',
  held: 'border-white/15 bg-surface-elevated text-neutral-200',
  sold: 'border-white/10 bg-surface text-neutral-400',
  rented: 'border-white/10 bg-surface text-neutral-400',
};

function renderListingIcon(status: ListingStatus): ReactNode {
  switch (status) {
    case 'active':
      return <Circle size={8} weight="fill" aria-hidden="true" />;
    case 'pending':
      return <CircleHalf size={11} weight="fill" aria-hidden="true" />;
    case 'draft':
      return <PencilSimple size={11} weight="bold" aria-hidden="true" />;
    case 'held':
      return <Pause size={10} weight="bold" aria-hidden="true" />;
    case 'sold':
    case 'rented':
      return <X size={10} weight="bold" aria-hidden="true" />;
  }
}

const SIZE_CLS = {
  sm: 'px-2 py-0.5 text-xs',
  md: 'px-3 py-1 text-xs',
} as const;

export type StatusTone = 'accent' | 'success' | 'progress' | 'danger' | 'neutral';

const TONE_PALETTE: Record<StatusTone, string> = {
  accent: 'border-sand-300/40 bg-sand-300/10 text-sand-100',
  success: 'border-emerald-500/30 bg-emerald-500/[0.08] text-emerald-200',
  progress: 'border-amber-400/35 bg-amber-400/[0.08] text-amber-100',
  danger: 'border-rose-400/40 bg-rose-400/[0.08] text-rose-100',
  neutral: 'border-white/10 bg-surface-elevated text-neutral-400',
};

function renderToneIcon(tone: StatusTone): ReactNode {
  switch (tone) {
    case 'accent':
      return <Circle size={8} weight="fill" aria-hidden="true" />;
    case 'success':
      return <Check size={11} weight="bold" aria-hidden="true" />;
    case 'progress':
      return <CircleHalf size={11} weight="fill" aria-hidden="true" />;
    case 'danger':
      return <WarningCircle size={11} weight="fill" aria-hidden="true" />;
    case 'neutral':
      return <Circle size={8} weight="regular" aria-hidden="true" />;
  }
}

function resolveCustomIcon(icon: ReactNode): ReactNode {
  if (typeof icon !== 'string') return icon;
  switch (icon) {
    case '▲':
      return <Flame size={11} weight="fill" aria-hidden="true" />;
    case '●':
      return <Circle size={8} weight="fill" aria-hidden="true" />;
    case '○':
      return <Circle size={8} weight="regular" aria-hidden="true" />;
    case '✕':
      return <X size={10} weight="bold" aria-hidden="true" />;
    case '✓':
      return <Check size={11} weight="bold" aria-hidden="true" />;
    case '✎':
      return <PencilSimple size={11} weight="bold" aria-hidden="true" />;
    default:
      return icon;
  }
}

type StatusBadgeProps = {
  label: string;
  size?: 'sm' | 'md';
  className?: string;
  /** Override the tone's default icon (accepts Phosphor ReactNode or legacy glyph key). */
  icon?: ReactNode;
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
  const iconNode =
    icon !== undefined
      ? resolveCustomIcon(icon)
      : tone
        ? renderToneIcon(tone)
        : renderListingIcon(status);
  return (
    <span
      data-testid={testId}
      className={
        'inline-flex items-center gap-1.5 rounded-md border font-medium tracking-normal tabular-nums ' +
        SIZE_CLS[size] +
        ' ' +
        palette +
        (className ? ' ' + className : '')
      }
    >
      <span aria-hidden="true" className="inline-flex shrink-0 items-center">
        {iconNode}
      </span>
      {label}
    </span>
  );
}

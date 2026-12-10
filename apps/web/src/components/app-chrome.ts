/** Dashboard section / field label — clean sentence case sans, never mono or shouty caps. */
export const APP_EYEBROW = 'text-xs font-medium tracking-normal';

/** Outer card container (16px radius, warm-stone surface + hairline framing). */
export const APP_CARD =
  'rounded-2xl border border-white/[0.08] bg-surface p-6';

/** Inner elevated panel / group surface (12px radius, stepped above card). */
export const APP_PANEL =
  'rounded-xl border border-white/[0.08] bg-surface-elevated p-4';

/** Primary action button (8px radius, brushed-brass sand-200 overridden by --brand-accent). */
export const APP_BTN_PRIMARY =
  'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-sand-200 px-4 py-2 text-sm font-medium text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:cursor-not-allowed disabled:opacity-40';

/** Secondary action button (8px radius, warm-stone elevated surface). */
export const APP_BTN_SECONDARY =
  'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-white/[0.08] bg-surface-elevated px-4 py-2 text-sm font-medium text-neutral-100 transition-colors duration-150 ease-out hover:border-white/[0.16] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:cursor-not-allowed disabled:opacity-40';

/** Ghost / quiet toolbar action button (8px radius). */
export const APP_BTN_GHOST =
  'inline-flex min-h-9 items-center justify-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium text-neutral-300 transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 disabled:cursor-not-allowed disabled:opacity-40';

/** Form text input / textarea baseline (8px radius, 16px mobile zoom guarded in globals.css). */
export const APP_INPUT =
  'w-full rounded-lg border border-white/[0.08] bg-surface-elevated px-3 py-2 text-sm text-neutral-100 placeholder:text-neutral-500 outline-none transition-colors duration-150 ease-out focus:border-sand-300/60 focus:bg-surface-hover focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:cursor-not-allowed disabled:opacity-50';

/** Compact keyboard shortcut keycap (6px radius, mono reserved for keycaps). */
export const APP_KEYCAP =
  'inline-flex items-center justify-center rounded-md border border-white/[0.10] bg-surface-elevated px-1.5 py-0.5 font-mono text-[11px] font-medium leading-none tabular-nums text-neutral-300';

/** Compact inline badge / chip (6px radius). */
export const APP_BADGE =
  'inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-surface-elevated px-2 py-0.5 text-xs font-medium text-neutral-200';

import { forwardRef, type SelectHTMLAttributes } from 'react';

/**
 * Drop-in replacement for a native `<select>` that removes the OS-default
 * dropdown arrow and draws a custom chevron matching the design system
 * (off-black surface, white/10 borders, sand focus). The open option panel
 * already renders dark via the global `color-scheme: dark`.
 *
 * Sizing/layout classes that affect the outer box (w-full, max-w-*, flex-1,
 * inline-block) go on `wrapperClassName` — the wrapper is the positioned
 * element. Everything else (border, bg, padding, text, focus) goes on
 * `className`, exactly like the native element. Leave room on the right for
 * the chevron: use `pr-9` (input-size) or `pr-8` (pill-size) instead of `px-*`.
 *
 * Presentational only (no hooks), so it works inside both server and client
 * components — onChange/onBlur are forwarded to the native element.
 */
export const selectCls =
  // RESP (mobile audit #13): add a visible focus-visible ring (outline-none
  // alone left only a border/bg change).
  'w-full rounded-md border border-white/10 bg-white/[0.02] py-2 pl-3 pr-9 text-[14.5px] text-neutral-100 outline-none transition focus:border-sand-300/60 focus:bg-white/[0.04] focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas';

interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  /** Classes for the positioned wrapper — put w-full / max-w-* / flex-1 here. */
  wrapperClassName?: string;
  /** Override the chevron position/size (defaults suit input-size selects). */
  iconClassName?: string;
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { className = '', wrapperClassName = '', iconClassName = '', children, ...props },
  ref,
) {
  return (
    <span className={`group relative inline-block ${wrapperClassName}`}>
      <select
        ref={ref}
        className={`w-full cursor-pointer appearance-none disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
        {...props}
      >
        {children}
      </select>
      <svg
        viewBox="0 0 256 256"
        aria-hidden="true"
        className={`pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-neutral-500 transition-colors group-focus-within:text-sand-300 ${iconClassName}`}
      >
        <path
          d="M208 96l-80 80-80-80"
          fill="none"
          stroke="currentColor"
          strokeWidth="20"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
});

import { forwardRef, type SelectHTMLAttributes } from 'react';
import { CaretDown } from '@phosphor-icons/react/dist/ssr';

/**
 * Drop-in replacement for a native `<select>` that removes the OS-default
 * dropdown arrow and draws a custom chevron matching the design system
 * (warm-stone elevated surface, white/[0.08] hairlines, sand focus).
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
  'w-full rounded-lg border border-white/[0.08] bg-surface-elevated py-2 pl-3 pr-9 text-sm text-neutral-100 outline-none transition-colors duration-150 ease-out focus:border-sand-300/60 focus:bg-surface-hover focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas';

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
        // React resets a form after its action but leaves the option picked at
        // mount as the default, so a saved select would jump back to its old
        // value. Remounting on a new default keeps it on what was saved.
        key={props.defaultValue === undefined ? undefined : String(props.defaultValue)}
        ref={ref}
        className={`w-full cursor-pointer appearance-none disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
        {...props}
      >
        {children}
      </select>
      <CaretDown
        size={14}
        weight="bold"
        aria-hidden="true"
        className={`pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-neutral-400 transition-colors duration-150 ease-out group-focus-within:text-sand-300 ${iconClassName}`}
      />
    </span>
  );
});

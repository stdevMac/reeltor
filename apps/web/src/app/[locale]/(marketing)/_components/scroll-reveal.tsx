import { type ReactNode } from 'react';

interface RevealProps {
  children: ReactNode;
  delay?: number;
  className?: string;
}

/**
 * SSR-stable entry reveal. Pure CSS animation triggered on mount via the
 * `.fade-up` utility defined in globals.css. No JS, no hydration timing
 * risk, and `prefers-reduced-motion` is honored via the CSS media query.
 *
 * `delay` is in seconds, applied via `animation-delay`.
 */
export function Reveal({ children, delay = 0, className }: RevealProps) {
  const style =
    delay > 0
      ? { animationDelay: `${delay}s` }
      : undefined;
  return (
    <div className={`fade-up ${className ?? ''}`} style={style}>
      {children}
    </div>
  );
}

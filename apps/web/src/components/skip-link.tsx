export const MAIN_CONTENT_ID = 'main-content';

/**
 * Keyboard/screen-reader bypass for the sidebar and marketing nav. Visually
 * hidden until it receives focus, then drops in as a pill at the top-left.
 * Render it as the first focusable element of a layout, and give the page's
 * `<main>` `id={MAIN_CONTENT_ID}` plus `tabIndex={-1}` so focus lands on it.
 */
export function SkipLink({ label }: { label: string }) {
  return (
    <a
      href={`#${MAIN_CONTENT_ID}`}
      // `not-sr-only` resets padding, so the box must be re-applied under focus.
      className="sr-only rounded-full bg-sand-200 text-[13px] font-medium text-neutral-950 shadow-lg focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:inline-flex focus:min-h-10 focus:items-center focus:px-4 focus:outline-none focus:ring-2 focus:ring-sand-300/60"
    >
      {label}
    </a>
  );
}

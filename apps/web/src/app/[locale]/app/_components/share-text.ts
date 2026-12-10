/**
 * Pure, framework-free helpers for building WhatsApp share text and hrefs.
 *
 * Kept dependency-free so they can be unit-tested in the node-env Vitest
 * suite without a DOM.  The React components that need them import from here.
 */

/**
 * Build the pre-filled message text for a WhatsApp share.
 * Matches the "{address} · {url}" semantics used by `buildWhatsAppShare` in
 * video-reveal.logic.ts (which delegates here).
 */
export function buildWhatsAppShareText({
  address,
  url,
}: {
  address: string;
  url: string;
}): string {
  const a = address.trim();
  return a ? `${a} · ${url}` : url;
}

/**
 * Build a `wa.me` href with a pre-encoded `?text=` query.
 *
 * - When `phoneDigits` is provided (any format), all non-digit characters are
 *   stripped and the number is embedded in the path, producing a direct-to-
 *   contact link (`https://wa.me/<digits>?text=…`).
 * - Without a number, the universal share form is used (`https://wa.me/?text=…`).
 */
export function buildWaHref({
  phoneDigits,
  text,
}: {
  phoneDigits?: string;
  text: string;
}): string {
  const digits = (phoneDigits ?? '').replace(/\D/g, '');
  const q = `?text=${encodeURIComponent(text)}`;
  return digits ? `https://wa.me/${digits}${q}` : `https://wa.me/${q}`;
}

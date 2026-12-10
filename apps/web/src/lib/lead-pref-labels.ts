/** Normalize an LLM-emitted timeline/financing string into a catalog key. */
export function slugifyPrefValue(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .replace(/[^a-z0-9_]/g, '');
}

/**
 * next-intl returns the namespaced dotted path on missing keys (e.g.
 * `leads.timeline.60_dias` when the LLM emitted `60_dias` and we never
 * translated it). Detect that case and fall back to a humanized version
 * of the bare key so the lead bank never shows a raw identifier.
 */
export function safeT(
  t: ((k: string) => string) & { has?: (k: string) => boolean },
  key: string,
  fallback: string,
): string {
  const pretty = fallback.replace(/_/g, ' ').trim();
  try {
    if (typeof t.has === 'function' && !t.has(key)) return pretty;
    const v = t(key);
    if (typeof v !== 'string' || v.length === 0) return pretty;
    if (v === key || v.endsWith('.' + key)) return pretty;
    return v;
  } catch {
    return pretty;
  }
}

export function localizePrefValue(
  t: ((k: string) => string) & { has?: (k: string) => boolean },
  kind: 'timeline' | 'financing',
  raw: string,
): string {
  const key = slugifyPrefValue(raw);
  return safeT(t, `${kind}.${key}`, key);
}

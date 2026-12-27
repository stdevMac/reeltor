export function slugify(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // strip combining diacritics
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, ''); // the cut can land right after a separator
}

export function nextDisambiguatedSlug(
  base: string,
  existingSlugs: ReadonlySet<string>,
): string {
  if (!existingSlugs.has(base)) return base;
  for (let i = 2; i < 10_000; i++) {
    const candidate = `${base}-${i}`;
    if (!existingSlugs.has(candidate)) return candidate;
  }
  throw new Error(`Could not find a unique slug derived from "${base}"`);
}

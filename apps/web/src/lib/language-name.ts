// Resolve a BCP-47 language code (e.g. "es-AR", "en", "pt-BR") into a
// human-readable language name in the viewer's locale. Agents store these
// as raw codes; users never need to see the code.

export function languageName(viewerLocale: string, code: string): string {
  // Strip the region tag so "es-AR" maps to "Spanish" rather than
  // "Argentinian Spanish" — the regional variant is noise on a public
  // profile, and the runtime sometimes returns the code verbatim for
  // unsupported regional variants.
  const base = code.split('-')[0]!.toLowerCase();
  try {
    const dn = new Intl.DisplayNames([viewerLocale], { type: 'language' });
    const name = dn.of(base);
    if (typeof name === 'string' && name.length > 0 && name !== base) {
      // Capitalize the first letter for languages where DisplayNames returns
      // a lowercase noun (Spanish/Portuguese do this for "español"/"inglês").
      return name[0]!.toUpperCase() + name.slice(1);
    }
  } catch {
    // Fall through to the raw code.
  }
  return code;
}

export function languageNamesList(
  viewerLocale: string,
  codes: readonly string[],
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const code of codes) {
    const name = languageName(viewerLocale, code);
    if (seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

/**
 * Small HTML readers for pages from any site. Each one reads the page once from
 * start to end, so a hostile page cannot keep the worker busy: an expression
 * like `<meta[^>]+name=` rescans the rest of the page for every `<meta`.
 */

/** Longest tag worth reading attributes from. */
const MAX_TAG_LENGTH = 16_384;

/** End of the tag starting at `from`, ignoring `>` inside quoted values. */
function tagEnd(html: string, from: number, closed: Record<string, boolean>): number {
  const next = />|=\s?(["'])/g;
  next.lastIndex = from;
  for (let m = next.exec(html); m; m = next.exec(html)) {
    const quote = m[1];
    if (!quote) return m.index;
    if (closed[quote] === false) continue;
    const close = html.indexOf(quote, next.lastIndex);
    if (close === -1) closed[quote] = false;
    else next.lastIndex = close + 1;
  }
  return -1;
}

/** Attributes of every `<name ...>` tag, with lowercase attribute names. */
export function* tagAttributes(html: string, name: string): Generator<Map<string, string>> {
  const open = new RegExp(`<${name}(?=[\\s/])`, 'gi');
  const closed: Record<string, boolean> = {};
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const end = tagEnd(html, open.lastIndex, closed);
    if (end === -1) return;
    const tag = html.slice(open.lastIndex, end);
    open.lastIndex = end;
    if (tag.length > MAX_TAG_LENGTH) continue;
    const attributes = new Map<string, string>();
    for (const a of tag.matchAll(/(?<![\w:.-])([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const key = a[1]!.toLowerCase();
      if (!attributes.has(key)) attributes.set(key, a[2] ?? a[3] ?? '');
    }
    yield attributes;
  }
}

/** Opening tag and text of every `<name>...</name>` element. */
export function* elements(
  html: string,
  name: string,
): Generator<{ tag: string; text: string }> {
  const open = new RegExp(`<${name}(?:\\s[^<>]*)?>`, 'gi');
  const close = new RegExp(`</${name}\\s{0,8}>`, 'gi');
  for (let m = open.exec(html); m; m = open.exec(html)) {
    close.lastIndex = open.lastIndex;
    const end = close.exec(html);
    if (!end) return;
    yield { tag: m[0], text: html.slice(open.lastIndex, end.index) };
    open.lastIndex = close.lastIndex;
  }
}

/** Raw text of every JSON-LD block. */
export function* jsonLdBlocks(html: string): Generator<string> {
  for (const { tag, text } of elements(html, 'script')) {
    if (/\stype=["']?application\/ld\+json/i.test(tag)) yield text;
  }
}

import type { ReactNode } from 'react';

const URL_RE = /https?:\/\/[^\s<>"“”«»]+/gi;

/** The link without the punctuation of the sentence around it. */
function trimmed(url: string): string {
  let end = url.length;
  for (; end > 0; end--) {
    const last = url[end - 1]!;
    if (last === ')') {
      // "https://x.com/a_(b)" ends in its own bracket, "(https://x.com)" does not.
      const link = url.slice(0, end);
      if (link.split('(').length >= link.split(')').length) break;
    } else if (!/[.,;:!?…'’*\]}]/.test(last)) break;
  }
  return url.slice(0, end);
}

function isUrl(text: string): boolean {
  try {
    return Boolean(new URL(text));
  } catch {
    return false;
  }
}

/** Text whose http(s) addresses can be clicked. Everything else stays text. */
export function LinkedText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(URL_RE)) {
    const url = trimmed(match[0]);
    if (!isUrl(url)) continue;
    parts.push(
      text.slice(last, match.index),
      <a
        key={match.index}
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className="break-all underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/60"
      >
        {url}
      </a>,
    );
    last = match.index + url.length;
  }
  return (
    <>
      {parts}
      {text.slice(last)}
    </>
  );
}

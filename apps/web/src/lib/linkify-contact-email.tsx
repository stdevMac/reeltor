import type { ReactNode } from 'react';

const EMAIL_RE = /([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g;

/**
 * Split a legal/marketing prose string so bare contact emails become real
 * `mailto:` anchors. Used on Terms/Privacy where copy embeds support@example.com
 * as plain text. Does not invent addresses — only linkifies what is already
 * present in the string.
 */
export function linkifyContactEmails(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  const re = new RegExp(EMAIL_RE.source, 'g');
  while ((match = re.exec(text)) !== null) {
    const email = match[1];
    if (match.index > last) {
      parts.push(text.slice(last, match.index));
    }
    parts.push(
      <a
        key={`${email}-${match.index}`}
        href={`mailto:${email}`}
        className="-my-1.5 inline-block py-1.5 underline decoration-white/25 underline-offset-2 transition hover:decoration-sand-200 hover:text-sand-100"
      >
        {email}
      </a>,
    );
    last = match.index + email.length;
  }
  if (last < text.length) {
    parts.push(text.slice(last));
  }
  return parts.length > 0 ? parts : [text];
}

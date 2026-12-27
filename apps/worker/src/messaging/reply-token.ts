import { randomBytes } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/**
 * Returns a 3-char uppercase alphanumeric reply token (base-36 from random
 * bytes). 36^3 = 46,656 combinations. Escalation summaries embed it as
 * `[#XYZ]` so the agent can target a specific thread when >1 is escalated.
 */
export function generateReplyToken(): string {
  const bytes = randomBytes(3);
  let out = '';
  for (let i = 0; i < 3; i++) {
    out += ALPHABET[bytes[i]! % ALPHABET.length];
  }
  return out;
}

/**
 * Scans for the first `[#XYZ]` bracketed token and returns the 3 chars (sans
 * the `#` and brackets), or null. Only the bracketed form is matched so a bare
 * `#12` property code in prose never registers as a routing token.
 */
export function extractReplyToken(text: string): string | null {
  const m = text.match(/\[#([A-Z0-9]{3})\]/);
  return m ? m[1]! : null;
}

const APPROVAL_RE = /^(ok|okay|dale|s[íi]|sim|yes|listo|perfecto|perfeito|👍|✅)[\s.!]*$/iu;
/** True when the agent's reply is a bare approval of a parked draft (vs an
 *  edit/override). Whitespace + trailing punctuation tolerated. */
export function isApprovalReply(text: string): boolean {
  return APPROVAL_RE.test(text.trim());
}

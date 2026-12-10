/**
 * Deterministic PII redaction for transcripts before they enter git.
 * Names → BUYER_n (stable within a redactor instance); phones → [PHONE];
 * emails → [EMAIL]. Listing facts (prices, m², expensas) must survive — they
 * are the substance the evals score against.
 *
 * Known gaps (deliberate — rely on human curation of anything entering git):
 * social handles (@usuario) and free-text street addresses are NOT redacted;
 * 7-digit bare numbers survive (the 8+ digit rule is what keeps prices safe).
 */

// Escapes special regex characters in a literal string so it can be embedded
// in a RegExp without accidentally acting as a metacharacter.
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// WhatsApp JID: numeric-only local-part followed by @s.whatsapp.net.
// Matched BEFORE the generic email regex so the digits become [PHONE],
// not [EMAIL]. The @s.whatsapp.net suffix is left in place intentionally.
const JID_RE = /\d{8,}@s\.whatsapp\.net/g;

// Generic email — runs AFTER JID substitution so JIDs are never caught here.
const EMAIL_RE = /[\w.+-]+@[\w-]+\.[\w.]+/g;

// Phone numbers: 8+ digit runs with optional +, leading paren, spaces, dots,
// dashes, parens. Catches: +54 9 11 5555-4444, (11) 98888-7777, 5491155554444.
// Lookbehind (?<![\d$.]) prevents matching inside prices like $546.000.
const PHONE_RE = /(?<![\d$.])\(?\+?\d[\d\s().-]{7,}\d(?!\d)/g;

export interface Redactor {
  redact(text: string): string;
}

export function createRedactor(opts: { names: string[] }): Redactor {
  // Build token map by INPUT ORDER (BUYER_1 = first name provided, etc.).
  // Filter out single-character/empty names to avoid trivial collisions.
  const filtered = opts.names.filter((n) => n.trim().length > 1);
  const nameToken = new Map<string, string>();
  filtered.forEach((n, i) => nameToken.set(n, `BUYER_${i + 1}`));

  // For replacement we iterate longest-first so "María González" is replaced
  // before a hypothetical "María" entry — but the token index reflects the
  // original caller-supplied order, not the sorted order.
  const namesLongestFirst = [...filtered].sort((a, b) => b.length - a.length);

  return {
    redact(text: string): string {
      let out = text;

      // 1. Names (longest-first to avoid partial matches, tokens by input order).
      // \p{L} word boundary: match the name only as a standalone word,
      // so a lowercase nickname ("ana", "fer") can't corrupt "ventana"/"oferta".
      for (const name of namesLongestFirst) {
        const token = nameToken.get(name)!;
        const re = new RegExp(`(?<![\\p{L}])${escapeRe(name)}(?![\\p{L}])`, 'gu');
        out = out.replace(re, token);
      }

      // 2. WhatsApp JIDs — numeric prefix → [PHONE], keep @s.whatsapp.net suffix.
      out = out.replace(JID_RE, (m) => `[PHONE]${m.slice(m.indexOf('@'))}`);

      // 3. Generic emails (JIDs already handled above so no collision).
      out = out.replace(EMAIL_RE, '[EMAIL]');

      // 4. Phone numbers — only if the digit run is ≥ 8 digits (guards prices).
      out = out.replace(PHONE_RE, (m) => {
        const digits = m.replace(/\D/g, '');
        return digits.length >= 8 ? '[PHONE]' : m;
      });

      return out;
    },
  };
}

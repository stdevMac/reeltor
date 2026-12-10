// Inbox message-body normalizers. The wa-runner sometimes persists raw,
// internal-looking strings as a message's bodyText (escalation prompts sent to
// the agent's personal WhatsApp; synthetic voice-message placeholders). The
// inbox renders bodyText verbatim, so without these helpers that plumbing
// ("[#POQ]", command-channel URLs, "Audio attached (...) [Size...]") leaks onto
// the agent's conversation view. These functions are intentionally defensive:
// if the runner's format ever changes, they degrade to a safe fallback rather
// than throwing or showing nothing.

/**
 * Extract the buyer's actual question from a raw escalation body. The runner
 * formats these as:
 *   [Realtor · TIME] (name) (slug · phone) asked: > "QUESTION" What should I
 *   tell them? [#POQ] https://.../inbox/<id>
 * We surface just the quoted QUESTION. When no quoted ask is present (older or
 * differently-shaped strings) we fall back to a trimmed 160-char slice so the
 * row still says *something* useful without the trailing tokens/URL.
 */
export function extractEscalationAsk(body: string): string {
  const trimmed = body.trim();
  if (!trimmed) return '';
  const quoted = trimmed.match(/>\s*"([^"]+)"/);
  if (quoted?.[1]) {
    // A multi-line ask is wired as `> "line1\n> line2\n> line3"` — the closing
    // quote only lands on the last line, so the captured block carries the
    // runner's continuation `> ` prefixes on every line after the first. Strip
    // them and collapse to one clean sentence. Single-line asks (no newline,
    // no `> `) pass through unchanged.
    return quoted[1]
      .split('\n')
      .map((line) => line.replace(/^\s*>\s?/, ''))
      .join(' ')
      .trim();
  }
  return trimmed.slice(0, 160);
}

/**
 * True when a message body is a synthetic voice-message placeholder rather than
 * real text — either the "[audio]" / "[audio message]" markers or the Kapso
 * "Audio attached (file) [Size: … | Type: …]" content string. The renderer uses
 * this to show a clean "Voice message" chip when the playable media couldn't be
 * resolved, instead of dumping the raw debug string.
 */
export function isVoicePlaceholderBody(body: string | null | undefined): boolean {
  if (!body) return false;
  const trimmed = body.trim();
  return (
    /^\[audio( message)?\]$/i.test(trimmed) || /^Audio attached/i.test(trimmed)
  );
}

/**
 * Format an escalation row's preview text for a one-line list view. The runner
 * persists the full command-channel prompt (header, quoted ask, "[#token]",
 * deep link) as bodyText; surfacing it verbatim leaks plumbing into the
 * Escalated-filter rows the agent scans first. We extract just the buyer's
 * quoted ask (via extractEscalationAsk), or — when the ask is a voice-note
 * placeholder — return the supplied "Voice message" label instead of the raw
 * "Audio attached (…)" blob. The caller passes the RAW preview (not a
 * whitespace-collapsed copy) so the extraction regex matches exactly as the
 * conversation-detail view does.
 */
export function escalationPreviewText(
  rawPreview: string | null | undefined,
  voiceLabel: string,
): string {
  const ask = extractEscalationAsk(rawPreview ?? '');
  return isVoicePlaceholderBody(ask) ? voiceLabel : ask;
}

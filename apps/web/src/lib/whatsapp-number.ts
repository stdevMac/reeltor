/**
 * The configured personal number is stored E.164 ("+5491155555555"); the
 * connected Baileys session stores a JID ("5491155555555@s.whatsapp.net").
 * To compare them we reduce both to bare digits.
 */
export function normalizeWhatsappDigits(
  value: string | null | undefined,
): string {
  if (!value) return '';
  const beforeAt = value.split('@')[0] ?? '';
  return beforeAt.replace(/\D/g, '');
}

/**
 * True when both numbers are present and differ — i.e. the runner is paired to
 * a number other than the one the agent has configured in Settings. Returns
 * false if either side is missing (nothing to warn about yet).
 */
export function personalNumberDrifted(
  personalE164: string | null | undefined,
  workJid: string | null | undefined,
): boolean {
  const a = normalizeWhatsappDigits(personalE164);
  const b = normalizeWhatsappDigits(workJid);
  if (!a || !b) return false;
  return a !== b;
}

// Build a wa.me deep-link URL with a prefilled message.
//
// Why a dedicated util: LATAM buyers strongly prefer WhatsApp over web forms.
// We expose a "Chat on WhatsApp" CTA on public agent + listing pages that
// hands the buyer straight into wa.me — preserving listing context so the
// agent's first message already knows which property is in play.
//
// wa.me expects digits only (no leading "+"), so we normalise common input
// shapes (E.164 with leading "+", spaces, dashes, parentheses) into a bare
// digit string. The message is URI-encoded so newlines, accents, and the
// listing address survive the round-trip intact.

export function buildWaUrl(opts: {
  phoneE164: string;
  message: string;
}): string {
  const digits = opts.phoneE164.replace(/[^\d]/g, '');
  if (!digits) {
    // Empty after normalisation = nothing we can deep-link to. The caller is
    // expected to gate rendering on agent.personalWhatsappE164 being present,
    // so this throw flags a real misconfiguration rather than a UX edge case.
    throw new Error('buildWaUrl: phoneE164 has no digits after normalisation');
  }
  const encoded = encodeURIComponent(opts.message);
  return `https://wa.me/${digits}?text=${encoded}`;
}

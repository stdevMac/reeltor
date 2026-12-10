import { e164ToJid } from './transport/index';

export interface EscalationTarget {
  personalJid: string;
  sameNumberMode: boolean;
}

/**
 * Decide where buyer-escalations go. When the agent has configured a personal
 * WhatsApp number that DIFFERS from their business (own) number, escalations are
 * WhatsApp'd to that personal number (sameNumberMode=false). When it's unset or
 * identical to the business number, we stay on the email out-of-band path
 * (sameNumberMode=true) — a single number can't self-chat.
 */
export function pickEscalationTarget(input: {
  ownJid: string;
  personalE164: string | null | undefined;
}): EscalationTarget {
  const e = input.personalE164?.trim();
  const personalJid = e ? e164ToJid(e) : null;
  if (personalJid && personalJid !== input.ownJid) {
    return { personalJid, sameNumberMode: false };
  }
  return { personalJid: input.ownJid, sameNumberMode: true };
}

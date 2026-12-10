// Pure helper extracted from `_actions.ts` because Next.js' "use server"
// modules can only export async functions — and this predicate is sync.
//
// Source of truth for "is this agent's WhatsApp currently paired and able
// to deliver outbound?". Used by:
//   - firstTouchAction (belt-and-suspenders server gate).
//   - The listing detail page (gates the "Send first message" button).
//   - The welcome card / activation checklist on the listings index.
//
// Requires: workJid present, no disconnect reason, and a non-null
// lastConnectedAt — the third condition catches the surprising state where
// a row was inserted with a workJid by the pairing flow but the session
// never completed a handshake.
import type { whatsappSessions } from '@reeltor/db';

export function isWhatsappPaired(
  session:
    | {
        workJid?: string | null;
        lastConnectedAt?: Date | null;
        lastDisconnectReason?: string | null;
      }
    | undefined
    | null,
): boolean {
  if (!session) return false;
  if (!session.workJid) return false;
  if (session.lastDisconnectReason) return false;
  if (!session.lastConnectedAt) return false;
  return true;
}

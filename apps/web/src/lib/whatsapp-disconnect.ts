// Maps the raw Kapso/transport disconnect reason string onto a stable key the
// i18n catalogues can resolve into a friendly per-locale message.
//
// Under Kapso coexistence the only reasons the runtime ever stores are:
//   'manual_disconnect'      — KapsoTransport.disconnect() (user clicked Disconnect)
//   'session_unavailable'    — startSession() threw because no Kapso number is
//                              connected yet (message contains "no connected Kapso
//                              number")
//   <anything else>          — unexpected error surfaced by the runner bridge
//
// Baileys-era keys (logged_out, qr_refs_attempts_ended, etc.) are no longer
// emitted, but we keep their catalogue entries mapped to the generic 'unknown'
// fallback so stored DB values from a pre-migration deployment render cleanly
// and no raw string ever leaks to the user.

const KEYS = [
  'manual_disconnect',
  'session_unavailable',
  'unknown',
] as const;

export type DisconnectReasonKey = (typeof KEYS)[number];

export function mapDisconnectReasonKey(
  raw: string | null | undefined,
): DisconnectReasonKey {
  if (!raw) return 'unknown';
  const r = raw.toLowerCase();

  // Explicit user-initiated disconnect from the Disconnect button.
  if (r === 'manual_disconnect') return 'manual_disconnect';

  // Runner failed to attach because the agent hasn't completed Kapso onboarding.
  if (r.includes('no connected kapso number')) return 'session_unavailable';

  // All Baileys-era reasons and any other unknown strings collapse here.
  // The catalogue maps 'unknown' to a Kapso-accurate "reconnect via the setup
  // flow" message — never a raw string.
  return 'unknown';
}

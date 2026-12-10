export type WhatsappUiState = 'connected' | 'disconnected' | 'no_session';

export type ConnectionStatusKey =
  | 'stateConnected'
  | 'stateSameNumberFallback'
  | 'stateDisconnected'
  | 'stateNoSession';

/** Status pill copy: same-number connected is an explicit email fallback, not green Connected. */
/** Green "just connected" flash is only honest when numbers are distinct. */
export function showJustConnectedBanner(
  connectedQuery: string | undefined,
  state: WhatsappUiState,
  sameNumberMode: boolean,
): boolean {
  return connectedQuery === '1' && state === 'connected' && !sameNumberMode;
}

export function connectionStatusKey(
  state: WhatsappUiState,
  sameNumberMode: boolean,
): ConnectionStatusKey {
  if (state === 'connected' && sameNumberMode) return 'stateSameNumberFallback';
  if (state === 'connected') return 'stateConnected';
  if (state === 'disconnected') return 'stateDisconnected';
  return 'stateNoSession';
}

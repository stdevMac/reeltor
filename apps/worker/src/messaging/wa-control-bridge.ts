/**
 * Wires the WA control bus into the runner.
 *
 * Per agent, we:
 *   - subscribe to wa:commands:<userId> so the web app can ask us to
 *     disconnect the session
 *   - publish wa:events:<userId> on every connection update so the web app
 *     can reflect state on the connect page
 *
 * Under Kapso coexistence the transport is attached at boot (fed by the
 * wa:inbound bus), so the 'connect' command path is vestigial — kept only
 * to satisfy the still-exercised disconnect path. The transport factory is
 * injected so this file stays free of transport imports and can be
 * unit-tested with a stub.
 */
import type {
  WaControlSubscriber,
  WaControlPublisher,
  WaEvent,
} from '@reeltor/messaging';
import type {
  ConnectionUpdate,
  WhatsappTransport,
} from './transport/index';
import { jidToE164 } from './transport/index';

export interface WaControlBridgeOptions {
  userId: string;
  subscriber: WaControlSubscriber;
  publisher: WaControlPublisher;
  /** Builds the transport when a 'connect' command is received. */
  startSession: () => Promise<WhatsappTransport>;
  /**
   * Persists connection state to whatsapp_sessions so the UI can render
   * "Last connected at X" or "Disconnected because Y" without polling
   * Redis. Injected so tests can omit DB writes.
   */
  onConnected?: (workJid: string) => Promise<void>;
  onDisconnected?: (reason: string | null) => Promise<void>;
  /**
   * The agent's personal WhatsApp in E.164. When the paired work JID resolves
   * to the same E.164 (same-number agent), escalations must go out-of-band.
   */
  agentPersonalE164?: string;
  /** Called once at 'open' when the work JID == the personal E.164 (ESC-1). */
  onSameNumberDetected?: (workJid: string) => Promise<void>;
  /**
   * Transport already started at boot (eager attach). Disconnect must tear
   * this down even when no 'connect' command ever ran through the bridge.
   */
  getLiveTransport?: () => WhatsappTransport | null;
  /** Called after disconnect so the runner drops its liveTransport handle. */
  onTransportCleared?: () => void;
  /** Optional logger; falls back to console.log. */
  logger?: { info: (...a: unknown[]) => void; error: (...a: unknown[]) => void };
}

export async function attachWaControlBridge(
  opts: WaControlBridgeOptions,
): Promise<void> {
  let currentTransport: WhatsappTransport | null = null;

  await opts.subscriber.onCommand(opts.userId, async (command) => {
    if (command.kind === 'connect') {
      if (currentTransport) {
        // Already connected; just send the latest state back so the UI
        // updates immediately on reconnect.
        await opts.publisher.publishEvent(opts.userId, {
          kind: 'state',
          state: currentTransport.getOwnJid() ? 'open' : 'connecting',
        });
        return;
      }
      try {
        const transport = await opts.startSession();
        currentTransport = transport;
        transport.onConnectionUpdate((u) => {
          void publishConnection(opts.publisher, opts.userId, u).catch((err) =>
            opts.logger?.error?.({ err }, 'wa control: publish state failed'),
          );
          if (u.state === 'open') {
            const jid = transport.getOwnJid();
            if (
              jid &&
              opts.agentPersonalE164 &&
              opts.onSameNumberDetected &&
              jidToE164(jid) === opts.agentPersonalE164
            ) {
              void opts
                .onSameNumberDetected(jid)
                .catch((err) =>
                  opts.logger?.error?.(
                    { err },
                    'wa control: onSameNumberDetected failed',
                  ),
                );
            }
            if (jid && opts.onConnected) {
              void opts.onConnected(jid).catch((err) =>
                opts.logger?.error?.({ err }, 'wa control: onConnected failed'),
              );
            }
          }
          if (u.state === 'closed') {
            currentTransport = null;
            if (opts.onDisconnected) {
              void opts
                .onDisconnected(u.reason ?? null)
                .catch((err) =>
                  opts.logger?.error?.(
                    { err },
                    'wa control: onDisconnected failed',
                  ),
                );
            }
          }
        });
      } catch (err) {
        opts.logger?.error?.({ err }, 'wa control: startSession failed');
        const reason = err instanceof Error ? err.message : String(err);
        await opts.publisher.publishEvent(opts.userId, {
          kind: 'state',
          state: 'closed',
          reason,
        });
        if (opts.onDisconnected) {
          try {
            await opts.onDisconnected(reason);
          } catch (persistErr) {
            opts.logger?.error?.(
              { persistErr },
              'wa control: onDisconnected persistence failed',
            );
          }
        }
      }
      return;
    }
    if (command.kind === 'disconnect') {
      const t = currentTransport ?? opts.getLiveTransport?.() ?? null;
      if (!t) return;
      currentTransport = null;
      opts.onTransportCleared?.();
      try {
        await t.disconnect();
      } catch (err) {
        opts.logger?.error?.({ err }, 'wa control: disconnect failed');
      }
    }
  });
}

async function publishConnection(
  publisher: WaControlPublisher,
  userId: string,
  update: ConnectionUpdate,
): Promise<void> {
  if (update.qr) {
    const event: WaEvent = { kind: 'qr', qr: update.qr };
    await publisher.publishEvent(userId, event);
  }
  const event: WaEvent = {
    kind: 'state',
    state: update.state,
    ...(update.reason ? { reason: update.reason } : {}),
  };
  await publisher.publishEvent(userId, event);
}

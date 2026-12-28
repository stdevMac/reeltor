/**
 * Wires the WA control bus into the runner.
 *
 * Per agent, we:
 *   - subscribe to wa:commands:<userId> so the web app can ask us to
 *     connect or disconnect the session
 *   - publish wa:events:<userId> on every connection update so the web app
 *     can reflect state on the connect page
 *
 * The transport is normally running since boot; 'connect' starts it if it is not
 * and asks it whether a phone is linked. The factory is injected so this file
 * stays free of transport imports and can be unit-tested with a stub.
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
  /** 'connect' could not start or link the session. */
  onStartFailed?: (reason: string) => Promise<void>;
  /** The provider asks to scan a code, so no phone is linked. */
  onUnlinked?: () => Promise<void>;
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
  const watched = new WeakSet<WhatsappTransport>();

  const report = (what: string, work: Promise<void> | undefined): void => {
    void work?.catch((err) =>
      opts.logger?.error?.({ err }, `wa control: ${what} failed`),
    );
  };

  const watch = (transport: WhatsappTransport): void => {
    if (watched.has(transport)) return;
    watched.add(transport);
    transport.onConnectionUpdate((u) => {
      if (u.qr) report('onUnlinked', opts.onUnlinked?.());
      report('publish state', publishConnection(opts.publisher, opts.userId, u));
      if (u.state === 'open') {
        const jid = transport.getOwnJid();
        if (jid) report('onConnected', opts.onConnected?.(jid));
      }
      if (u.state === 'closed') {
        currentTransport = null;
        report('onDisconnected', opts.onDisconnected?.(u.reason ?? null));
      }
    });
  };

  await opts.subscriber.onCommand(opts.userId, async (command) => {
    if (command.kind === 'connect') {
      try {
        // Also when there is one already: its phone may have been unlinked.
        const transport = await opts.startSession();
        currentTransport = transport;
        watch(transport);
        if (transport.link) {
          await transport.link();
        } else {
          await opts.publisher.publishEvent(opts.userId, {
            kind: 'state',
            state: transport.getOwnJid() ? 'open' : 'connecting',
          });
        }
      } catch (err) {
        opts.logger?.error?.({ err }, 'wa control: startSession failed');
        const reason = err instanceof Error ? err.message : String(err);
        await opts.publisher.publishEvent(opts.userId, {
          kind: 'state',
          state: 'closed',
          reason,
        });
        report('onStartFailed', opts.onStartFailed?.(reason));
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

/**
 * @reeltor/messaging — Unified messaging package:
 *   - Redis control/outbound/inbound bus + durable inbound backlog
 *   - MessagingTransport interface & WebhookBusTransport base
 *   - 4 free transports: DisabledTransport, TelegramTransport,
 *     MetaCloudTransport, EvolutionTransport (+ FakeTransport for tests)
 *   - Web Chat pub/sub channel helpers & heartbeat liveness helpers
 */

export * from './types';
export * from './send-failure';
export * from './config';
export * from './webhook-bus-transport';
export * from './transports/disabled';
export * from './transports/telegram';
export * from './transports/meta-cloud';
export * from './transports/evolution';
export * from './transports/fake';

import { isTelegramPeerJid } from './types';
import type {
  InboundWireMessage,
  OutboundCommand,
  WaCommand,
  WaEvent,
} from './types';

/**
 * ioredis ignores the promise an async `message` listener returns, so a handler
 * that throws (a DB blip, say) would surface as an unhandledRejection and take
 * the whole worker down. Contain it to the one message.
 */
async function runBusHandler(
  channel: string,
  run: () => void | Promise<void>,
): Promise<void> {
  try {
    await run();
  } catch (err) {
    console.error(
      `[messaging] ${channel} handler failed`,
      err instanceof Error ? err.message : err,
    );
  }
}

export interface RedisLike {
  publish(channel: string, message: string): Promise<number>;
  subscribe(channel: string): Promise<unknown>;
  unsubscribe?(channel: string): Promise<unknown>;
  on(
    event: 'message',
    handler: (channel: string, message: string) => void | Promise<void>,
  ): unknown;
  off(
    event: 'message',
    handler: (channel: string, message: string) => void | Promise<void>,
  ): unknown;
}

export interface RedisListLike {
  lpush(key: string, ...values: string[]): Promise<number>;
  ltrim(key: string, start: number, stop: number): Promise<unknown>;
  expire(key: string, seconds: number): Promise<unknown>;
  lrange(key: string, start: number, stop: number): Promise<string[]>;
  lrem(key: string, count: number, value: string): Promise<number>;
}

export function commandsChannel(userId: string): string {
  return `wa:commands:${userId}`;
}

export function commandsPattern(): string {
  return 'wa:commands:*';
}

export function userIdFromCommandsChannel(channel: string): string | null {
  const prefix = 'wa:commands:';
  if (!channel.startsWith(prefix)) return null;
  const userId = channel.slice(prefix.length);
  return userId.length > 0 ? userId : null;
}

export function eventsChannel(userId: string): string {
  return `wa:events:${userId}`;
}

export function outboundChannel(userId: string): string {
  return `wa:outbound:${userId}`;
}

function isWaCommand(value: unknown): value is WaCommand {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as { kind?: unknown };
  return v.kind === 'connect' || v.kind === 'disconnect';
}

function isOutboundCommand(value: unknown): value is OutboundCommand {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as {
    kind?: unknown;
    buyerJid?: unknown;
    text?: unknown;
    conversationId?: unknown;
    listingId?: unknown;
    messageId?: unknown;
    media?: unknown;
  };
  if (v.kind !== 'first_touch' && v.kind !== 'agent_reply') return false;
  if (typeof v.buyerJid !== 'string' || v.buyerJid.length === 0) return false;
  if (typeof v.text !== 'string') return false;
  if (typeof v.conversationId !== 'string' || v.conversationId.length === 0)
    return false;
  if (v.listingId !== null && typeof v.listingId !== 'string') return false;
  if (v.messageId !== undefined && typeof v.messageId !== 'string') return false;
  if (v.media !== undefined) {
    if (typeof v.media !== 'object' || v.media === null) return false;
    const m = v.media as { kind?: unknown; url?: unknown };
    if (m.kind !== 'image' && m.kind !== 'audio') return false;
    if (typeof m.url !== 'string' || m.url.length === 0) return false;
  }
  if (v.text.length === 0 && v.media === undefined) return false;
  return true;
}

function isWaEvent(value: unknown): value is WaEvent {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as {
    kind?: unknown;
    qr?: unknown;
    state?: unknown;
    message?: unknown;
  };
  if (v.kind === 'qr') return typeof v.qr === 'string';
  if (v.kind === 'connected' || v.kind === 'disconnected') return true;
  if (v.kind === 'error') return typeof v.message === 'string';
  if (v.kind === 'state') {
    return v.state === 'connecting' || v.state === 'open' || v.state === 'closed';
  }
  return false;
}

export class WaControlPublisher {
  constructor(private readonly redis: Pick<RedisLike, 'publish'>) {}

  async publishCommand(userId: string, command: WaCommand): Promise<void> {
    await this.redis.publish(commandsChannel(userId), JSON.stringify(command));
  }

  async publishEvent(userId: string, event: WaEvent): Promise<void> {
    await this.redis.publish(eventsChannel(userId), JSON.stringify(event));
  }
}

export class WaControlSubscriber {
  private readonly commandHandlers = new Map<
    string,
    (command: WaCommand) => void | Promise<void>
  >();
  private readonly eventHandlers = new Map<
    string,
    (event: WaEvent) => void | Promise<void>
  >();

  constructor(private readonly redis: RedisLike) {
    redis.on('message', async (channel, message) => {
      await runBusHandler(channel, () => this.dispatch(channel, message));
    });
  }

  async onCommand(
    userId: string,
    handler: (command: WaCommand) => void | Promise<void>,
  ): Promise<void> {
    const channel = commandsChannel(userId);
    this.commandHandlers.set(channel, handler);
    await this.redis.subscribe(channel);
  }

  async onEvent(
    userId: string,
    handler: (event: WaEvent) => void | Promise<void>,
  ): Promise<void> {
    const channel = eventsChannel(userId);
    this.eventHandlers.set(channel, handler);
    await this.redis.subscribe(channel);
  }

  private async dispatch(channel: string, message: string): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }
    const cmdHandler = this.commandHandlers.get(channel);
    if (cmdHandler && isWaCommand(parsed)) {
      await cmdHandler(parsed);
      return;
    }
    const evtHandler = this.eventHandlers.get(channel);
    if (evtHandler && isWaEvent(parsed)) {
      await evtHandler(parsed);
      return;
    }
  }
}

export class WaOutboundPublisher {
  constructor(private readonly redis: Pick<RedisLike, 'publish'>) {}

  async publishOutbound(
    userId: string,
    command: OutboundCommand,
  ): Promise<void> {
    await this.redis.publish(outboundChannel(userId), JSON.stringify(command));
  }
}

export class WaOutboundSubscriber {
  private readonly handlers = new Map<
    string,
    (command: OutboundCommand) => void | Promise<void>
  >();

  constructor(private readonly redis: RedisLike) {
    redis.on('message', async (channel, message) => {
      await runBusHandler(channel, () => this.dispatch(channel, message));
    });
  }

  async onOutbound(
    userId: string,
    handler: (command: OutboundCommand) => void | Promise<void>,
  ): Promise<void> {
    const channel = outboundChannel(userId);
    this.handlers.set(channel, handler);
    await this.redis.subscribe(channel);
  }

  private async dispatch(channel: string, message: string): Promise<void> {
    const handler = this.handlers.get(channel);
    if (!handler) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }
    if (!isOutboundCommand(parsed)) return;
    await handler(parsed);
  }
}

export function inboundChannel(userId: string): string {
  return `wa:inbound:${userId}`;
}

export function backlogKey(userId: string): string {
  return `wa:inbound:backlog:${userId}`;
}

export const WA_INBOUND_BACKLOG_CAP = 1000;
export const WA_INBOUND_BACKLOG_TTL_S = 7 * 24 * 60 * 60;

function isInboundWireMessage(value: unknown): value is InboundWireMessage {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.fromE164 === 'string' &&
    typeof v.text === 'string' &&
    (v.fromName === null || typeof v.fromName === 'string') &&
    (v.providerMessageId === null || typeof v.providerMessageId === 'string') &&
    typeof v.timestampMs === 'number'
  );
}

export class WaInboundPublisher {
  constructor(private readonly redis: Pick<RedisLike, 'publish'>) {}

  async publishInbound(
    userId: string,
    message: InboundWireMessage,
  ): Promise<number> {
    return this.redis.publish(inboundChannel(userId), JSON.stringify(message));
  }
}

export class WaInboundBacklog {
  constructor(private readonly redis: RedisListLike) {}

  async push(userId: string, message: InboundWireMessage): Promise<void> {
    const key = backlogKey(userId);
    await this.redis.lpush(key, JSON.stringify(message));
    await this.redis.ltrim(key, 0, WA_INBOUND_BACKLOG_CAP - 1);
    await this.redis.expire(key, WA_INBOUND_BACKLOG_TTL_S);
  }

  /**
   * Hand over what is queued, oldest first. Only delivered messages leave the
   * queue. One that is declined keeps the later ones of its own channel behind
   * it, so they stay in order, and never those of another channel.
   */
  async drain(
    userId: string,
    handler: (
      message: InboundWireMessage,
    ) => boolean | void | Promise<boolean | void>,
  ): Promise<number> {
    const key = backlogKey(userId);
    const raw = await this.redis.lrange(key, 0, -1);
    const blocked = new Set<string>();
    let removed = 0;
    for (const entry of raw.reverse()) {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(entry);
      } catch {
        // Unreadable: dropped below.
      }
      if (isInboundWireMessage(parsed)) {
        const channel = isTelegramPeerJid(parsed.fromE164)
          ? 'telegram'
          : (parsed.channel ?? 'whatsapp');
        if (blocked.has(channel)) continue;
        let delivered: boolean | void;
        try {
          delivered = await handler(parsed);
        } catch {
          delivered = false;
        }
        if (delivered === false) {
          blocked.add(channel);
          continue;
        }
      }
      // From the tail, where the oldest is. New messages are pushed at the head.
      await this.redis.lrem(key, -1, entry);
      removed++;
    }
    return removed;
  }
}

export class WaInboundSubscriber {
  private readonly handlers = new Map<
    string,
    (message: InboundWireMessage) => void | Promise<void>
  >();
  private readonly running = new Set<Promise<void>>();

  constructor(private readonly redis: RedisLike) {
    redis.on('message', async (channel, message) => {
      const handler = this.handlers.get(channel);
      if (!handler) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(message);
      } catch {
        return;
      }
      if (!isInboundWireMessage(parsed)) return;
      const wire = parsed;
      const done = runBusHandler(channel, () => handler(wire)).finally(() =>
        this.running.delete(done),
      );
      this.running.add(done);
      await done;
    });
  }

  /**
   * Stop receiving and wait for the messages already being handled. Once
   * unsubscribed, publishers see no receiver and queue in the durable backlog.
   */
  async stop(): Promise<void> {
    const channels = [...this.handlers.keys()];
    if (this.redis.unsubscribe) {
      await Promise.all(channels.map((ch) => this.redis.unsubscribe!(ch)));
    }
    await Promise.all(this.running);
    this.handlers.clear();
  }

  async onInbound(
    userId: string,
    handler: (message: InboundWireMessage) => void | Promise<void>,
  ): Promise<void> {
    this.handlers.set(inboundChannel(userId), handler);
    await this.redis.subscribe(inboundChannel(userId));
  }

  async offInbound(userId: string): Promise<void> {
    const channel = inboundChannel(userId);
    this.handlers.delete(channel);
    if (this.redis.unsubscribe) {
      await this.redis.unsubscribe(channel);
    }
  }
}

export interface HeartbeatRedis {
  get(key: string): Promise<string | null>;
}

/** The Redis key the worker messaging module writes every 15s with a 45s TTL when active. */
export function heartbeatKey(): string {
  return 'reeltor:wa-runner:heartbeat';
}

export const WA_HEARTBEAT_MAX_AGE_MS = 45_000;

export async function isRunnerLive(
  redis: HeartbeatRedis,
  nowMs: number = Date.now(),
): Promise<boolean> {
  const raw = await redis.get(heartbeatKey());
  if (!raw) return false;
  const ageMs = nowMs - Date.parse(raw);
  if (!Number.isFinite(ageMs) || ageMs > WA_HEARTBEAT_MAX_AGE_MS) return false;
  return true;
}

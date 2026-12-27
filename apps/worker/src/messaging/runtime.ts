/**
 * Unified Messaging Runtime folded into `apps/worker`.
 *
 * Replaces the standalone `apps/wa-runner` container. Runs inside the single
 * `reeltor-worker` process whenever any external messaging channel (Telegram,
 * Meta Cloud WhatsApp, Evolution QR sidecar, or Fake dev transport) is
 * configured. When all external messaging channels are disabled (the $0 OSS
 * default), it stays idle with zero extra polling and listens on Redis
 * `reeltor:settings:invalidated` so runtime configuration changes in the UI
 * activate messaging automatically without restarting containers.
 */
import pino from 'pino';
import IORedis from 'ioredis';
import { asc, eq, getTableColumns } from 'drizzle-orm';
import {
  agentProfile,
  db,
  getSettings,
  invalidateSettingsCache,
  markWaConnected,
  markWaDisconnected,
  runWithWorkspaceScopeMemo,
  subscribeSettingsInvalidation,
  users,
  whatsappSessions,
} from '@reeltor/db';
import {
  isLocalBaseUrl,
  isOpenRouterBaseUrl,
  OpenAiCompatibleClient,
  resolveLlmConfig,
  resolveLlmConfigAsync,
  type LlmClient,
  type ResolvedLlmConfig,
} from '@reeltor/conversation';
import { defaultLocale, isLocale, type Locale } from '@reeltor/i18n';
import { notifyEscalation } from '@reeltor/storage-notify/notify';
import {
  commandsPattern,
  EvolutionTransport,
  FakeTransport,
  heartbeatKey,
  isTelegramPeerJid,
  MetaCloudTransport,
  resolveMessagingConfig,
  TelegramTransport,
  WaControlPublisher,
  WaControlSubscriber,
  WaInboundBacklog,
  WaInboundSubscriber,
  type CarouselCard,
  type ConnectionHandler,
  type DownloadedMedia,
  type InboundWireMessage,
  type MessageHandler,
  type MessagingRuntimeConfig,
  type MessagingTransport,
  type OutboundCommand,
  type OutboundTextReceipt,
  type TransportHealth,
  type WaEventHandler,
} from '@reeltor/messaging';
import {
  agentMessagePattern,
  isAgentMessage,
  ViewingBacklogDrainer,
  ViewingNotifyBacklog,
  type AgentMessage,
  type ViewingNotification,
} from '@reeltor/scheduling';
import { buildAgentEngine } from './composition.js';
import { createDrizzleContextLabel } from './context-label-drizzle.js';
import type { Engine } from './engine.js';
import { pickEscalationTarget, type EscalationTarget } from './escalation-target.js';
import {
  flattenTemplateBodyParam,
  resolveEscalationTemplate,
} from './escalation-template.js';
import {
  beginFirstTouchDelivery,
  failFirstTouchCredit,
  markFirstTouchDeliveryUnknown,
  markFirstTouchProviderStarted,
  reserveFirstTouchCredit,
  succeedFirstTouchCredit,
} from './first-touch-billing.js';
import { InboundBacklogDrainer } from './inbound-backlog-drainer.js';
import { hydrationTarget } from './lazy-hydration.js';
import { createDrizzleLeadPrefs } from './lead-prefs-drizzle.js';
import { runManualOutboundDelivery } from './manual-outbound-delivery.js';
import { DrizzleMessageRecorder } from './message-recorder.js';
import { isOutsideWindowError } from './outside-window.js';
import { resolveReengageTemplate } from './reengage-template.js';
import {
  resolveSelectedWaServiceAccess,
  resolveWaServiceAccess,
} from './subscription-gate.js';
import { e164ToJid } from './transport/index.js';
import { resolveCanonicalBuyerJid } from './buyer-identity.js';
import {
  createViewingSenders,
  sendAgentTextWithLiveTransport,
} from './viewing-buyer-sender.js';
import {
  deliverWithViewingAuthority,
  dispatchBackloggedViewingNotification,
} from './viewing-delivery-authority.js';
import {
  handleViewingNotification,
  type ViewingSenders,
} from './viewing-notify-subscriber.js';
import { attachWaControlBridge } from './wa-control-bridge.js';
import { createDurableWaOutboundHandler } from './wa-outbound-bridge.js';

export const MESSAGING_PINO_REDACT = [
  '*.claimToken',
  '*.resolveCommand',
  '*.buyerJid',
] as const;

export function toLogSafeError(err: unknown): {
  name?: string;
  message: string;
  code?: string | number;
} {
  if (err instanceof Error) {
    const withCode = err as Error & { code?: string | number };
    const out: { name?: string; message: string; code?: string | number } = {
      name: err.name,
      message: err.message,
    };
    if (withCode.code !== undefined) out.code = withCode.code;
    return out;
  }
  if (typeof err === 'string') return { message: err };
  return { message: 'unknown error' };
}

function pickAgentLocale(profileLanguages: string[]): Locale {
  for (const lang of profileLanguages) {
    const full = lang === 'es' ? 'es-AR' : lang === 'pt' ? 'pt-BR' : lang;
    if (isLocale(full)) return full;
  }
  return defaultLocale;
}

function buildMessagingLlmFromResolved(
  resolved: ResolvedLlmConfig,
  log: pino.Logger,
): { primary: LlmClient | null; escalation?: LlmClient } {
  const configured =
    resolved.apiKey.length > 0 ||
    (resolved.baseUrl.length > 0 && isLocalBaseUrl(resolved.baseUrl));
  if (!configured) {
    log.info(
      'No LLM provider configured for messaging; replies use the factual no-model fallback',
    );
    return { primary: null };
  }

  const openRouter = isOpenRouterBaseUrl(resolved.baseUrl);
  const primaryModel = resolved.model;
  const escalationModel = openRouter
    ? process.env.OPENROUTER_ESCALATION_MODEL?.trim() || 'google/gemini-2.5-pro'
    : undefined;
  const fallbackModel = openRouter
    ? process.env.OPENROUTER_FALLBACK_MODEL?.trim() || 'google/gemini-2.5-flash-lite'
    : undefined;

  log.info(
    { baseUrl: resolved.baseUrl, primaryModel, escalationModel },
    'messaging LLM configured',
  );

  return {
    primary: new OpenAiCompatibleClient({
      baseUrl: resolved.baseUrl,
      apiKey: resolved.apiKey,
      model: primaryModel,
      jsonMode: resolved.jsonMode,
      fallbackModels:
        fallbackModel && fallbackModel !== primaryModel
          ? [fallbackModel]
          : undefined,
    }),
    escalation:
      escalationModel && escalationModel !== primaryModel
        ? new OpenAiCompatibleClient({
            baseUrl: resolved.baseUrl,
            apiKey: resolved.apiKey,
            model: escalationModel,
            jsonMode: resolved.jsonMode,
          })
        : undefined,
  };
}

export function makeMessagingLlm(log: pino.Logger): {
  primary: LlmClient | null;
  escalation?: LlmClient;
} {
  return buildMessagingLlmFromResolved(resolveLlmConfig('chat'), log);
}

export async function makeMessagingLlmAsync(log: pino.Logger): Promise<{
  primary: LlmClient | null;
  escalation?: LlmClient;
}> {
  const resolved = await resolveLlmConfigAsync('chat');
  return buildMessagingLlmFromResolved(resolved, log);
}

const DB_MESSAGING_KEYS = [
  'WA_TRANSPORT',
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_MODE',
  'TELEGRAM_WEBHOOK_SECRET',
  'TELEGRAM_WEBHOOK_URL',
  'TELEGRAM_ESCALATION_CHAT_ID',
  'WA_META_ACCESS_TOKEN',
  'WA_META_PHONE_NUMBER_ID',
  'WA_META_APP_SECRET',
  'WA_META_VERIFY_TOKEN',
  'WA_META_DISPLAY_PHONE_NUMBER',
  'EVOLUTION_API_URL',
  'EVOLUTION_API_KEY',
  'EVOLUTION_INSTANCE_NAME',
  'EVOLUTION_INSTANCE_PREFIX',
] as const;

/**
 * Load effective messaging configuration via `@reeltor/db`'s `getSettings(...)`
 * (using proper HKDF-SHA256 key derivation and SETTINGS_LOCK_ENV handling).
 * Falls back cleanly to `process.env` if DB is unavailable.
 */
export async function loadEffectiveMessagingConfig(): Promise<MessagingRuntimeConfig> {
  const merged: Record<string, string | undefined> = { ...process.env };
  try {
    if (typeof getSettings === 'function') {
      const settings = await getSettings(DB_MESSAGING_KEYS);
      for (const key of DB_MESSAGING_KEYS) {
        const val = settings[key];
        if (val !== undefined && val.trim() !== '') {
          merged[key] = val;
        }
      }
    }
  } catch {
    // DB unavailable or unmigrated — fall back to process.env.
  }
  return resolveMessagingConfig(merged);
}

/**
 * Wraps a per-agent WhatsApp transport alongside a shared Telegram transport so
 * WhatsApp (Meta Cloud / Evolution / Fake) and Telegram run concurrently for
 * the same agent without duplicating `getUpdates` pollers.
 */
export class CompositeMessagingTransport implements MessagingTransport {
  readonly kind: MessagingTransport['kind'];
  readonly wa: MessagingTransport;
  readonly telegram: TelegramTransport;
  private readonly attachTelegramInbound: boolean;

  constructor(opts: {
    wa: MessagingTransport;
    telegram: TelegramTransport;
    attachTelegramInbound: boolean;
  }) {
    this.wa = opts.wa;
    this.telegram = opts.telegram;
    this.kind = opts.wa.kind;
    this.attachTelegramInbound = opts.attachTelegramInbound;
  }

  private pickForPeer(peerId: string): MessagingTransport {
    return isTelegramPeerJid(peerId) ? this.telegram : this.wa;
  }

  async connect(): Promise<void> {
    // Both underlying transports are already connected before wrapping.
  }

  /** Clean detach without logging out Evolution or tearing down shared Telegram. */
  async closeCleanly(): Promise<void> {
    if (this.wa instanceof EvolutionTransport) {
      await this.wa.close();
    } else {
      await this.wa.disconnect();
    }
  }

  async disconnect(): Promise<void> {
    await this.closeCleanly();
  }

  async sendText(peerId: string, text: string): Promise<void> {
    await this.pickForPeer(peerId).sendText(peerId, text);
  }

  async sendTextTracked(
    peerId: string,
    text: string,
  ): Promise<OutboundTextReceipt> {
    const t = this.pickForPeer(peerId);
    if (t.sendTextTracked) return t.sendTextTracked(peerId, text);
    await t.sendText(peerId, text);
    return { providerMessageId: null };
  }

  async sendTemplate(
    peerId: string,
    input: { name: string; language: string; bodyParameters: string[] },
  ): Promise<void> {
    const t = this.pickForPeer(peerId);
    if (t.sendTemplate) {
      await t.sendTemplate(peerId, input);
      return;
    }
    throw new Error(`${t.kind} transport does not support templates`);
  }

  async sendInteractive(peerId: string, payload: unknown): Promise<void> {
    const t = this.pickForPeer(peerId);
    if (t.sendInteractive) await t.sendInteractive(peerId, payload);
  }

  async sendCarousel(
    peerId: string,
    bodyText: string,
    cards: CarouselCard[],
  ): Promise<void> {
    const t = this.pickForPeer(peerId);
    if (t.sendCarousel) await t.sendCarousel(peerId, bodyText, cards);
  }

  async sendImage(peerId: string, link: string, caption?: string): Promise<void> {
    const t = this.pickForPeer(peerId);
    if (t.sendImage) await t.sendImage(peerId, link, caption);
  }

  async sendImageTracked(
    peerId: string,
    link: string,
    caption?: string,
  ): Promise<OutboundTextReceipt> {
    const t = this.pickForPeer(peerId);
    if (t.sendImageTracked) return t.sendImageTracked(peerId, link, caption);
    if (t.sendImage) await t.sendImage(peerId, link, caption);
    return { providerMessageId: null };
  }

  async sendAudio(peerId: string, link: string): Promise<void> {
    const t = this.pickForPeer(peerId);
    if (t.sendAudio) await t.sendAudio(peerId, link);
  }

  async sendAudioTracked(
    peerId: string,
    link: string,
  ): Promise<OutboundTextReceipt> {
    const t = this.pickForPeer(peerId);
    if (t.sendAudioTracked) return t.sendAudioTracked(peerId, link);
    if (t.sendAudio) await t.sendAudio(peerId, link);
    return { providerMessageId: null };
  }

  async sendVideo(peerId: string, link: string, caption?: string): Promise<void> {
    const t = this.pickForPeer(peerId);
    if (t.sendVideo) await t.sendVideo(peerId, link, caption);
  }

  async sendTyping(peerId: string): Promise<void> {
    const t = this.pickForPeer(peerId);
    if (t.sendTyping) await t.sendTyping(peerId);
  }

  async sendTypingStop(peerId: string): Promise<void> {
    const t = this.pickForPeer(peerId);
    if (t.sendTypingStop) await t.sendTypingStop(peerId);
  }

  async sendRead(peerId: string, messageId: string): Promise<void> {
    const t = this.pickForPeer(peerId);
    if (t.sendRead) await t.sendRead(peerId, messageId);
  }

  async downloadMedia(mediaId: string): Promise<DownloadedMedia> {
    // Meta Cloud media IDs are purely numeric; Telegram file_ids are alphanumeric/base64url.
    const preferWa = /^\d+$/.test(mediaId);
    const ordered = preferWa ? [this.wa, this.telegram] : [this.telegram, this.wa];
    let lastErr: unknown;
    for (const candidate of ordered) {
      if (!candidate.downloadMedia) continue;
      try {
        return await candidate.downloadMedia(mediaId);
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error
      ? lastErr
      : new Error(`No transport could download mediaId "${mediaId}"`);
  }

  getOwnJid(): string | null {
    return this.wa.getOwnJid() ?? this.telegram.getOwnJid();
  }

  onMessage(handler: MessageHandler): void {
    this.wa.onMessage(handler);
    if (this.attachTelegramInbound) {
      this.telegram.onMessage(handler);
    }
  }

  onConnectionUpdate(handler: ConnectionHandler): void {
    this.wa.onConnectionUpdate(handler);
  }

  onEvent(handler: WaEventHandler): void {
    this.wa.onEvent?.(handler);
  }

  async deliverInbound(wire: InboundWireMessage): Promise<boolean> {
    const target =
      wire.channel === 'telegram' || isTelegramPeerJid(wire.fromE164)
        ? this.telegram
        : this.wa;
    if (!target.deliverInbound) return false;
    return target.deliverInbound(wire);
  }

  async healthCheck(): Promise<TransportHealth> {
    const waHealth = await this.wa.healthCheck();
    if (waHealth.ok) return waHealth;
    const tgHealth = await this.telegram.healthCheck();
    if (tgHealth.ok) return tgHealth;
    return waHealth;
  }
}

/**
 * Non-owner wrapper around a shared `TelegramTransport` so secondary agents can
 * send outbound Telegram messages without registering duplicate inbound
 * handlers or tearing down the shared poller when detached.
 */
class SharedTelegramOutboundProxy implements MessagingTransport {
  readonly kind = 'telegram' as const;
  private readonly shared: TelegramTransport;
  private readonly receiveInbound: boolean;

  constructor(shared: TelegramTransport, receiveInbound: boolean) {
    this.shared = shared;
    this.receiveInbound = receiveInbound;
  }

  async connect(): Promise<void> {}
  async disconnect(): Promise<void> {}
  sendText(peerId: string, text: string): Promise<void> {
    return this.shared.sendText(peerId, text);
  }
  sendTextTracked(peerId: string, text: string): Promise<OutboundTextReceipt> {
    return this.shared.sendTextTracked(peerId, text);
  }
  sendImage(peerId: string, link: string, caption?: string): Promise<void> {
    return this.shared.sendImage(peerId, link, caption);
  }
  sendImageTracked(
    peerId: string,
    link: string,
    caption?: string,
  ): Promise<OutboundTextReceipt> {
    return this.shared.sendImageTracked(peerId, link, caption);
  }
  sendAudio(peerId: string, link: string): Promise<void> {
    return this.shared.sendAudio(peerId, link);
  }
  sendAudioTracked(peerId: string, link: string): Promise<OutboundTextReceipt> {
    return this.shared.sendAudioTracked(peerId, link);
  }
  sendVideo(peerId: string, link: string, caption?: string): Promise<void> {
    return this.shared.sendVideo(peerId, link, caption);
  }
  sendTyping(peerId: string): Promise<void> {
    return this.shared.sendTyping(peerId);
  }
  downloadMedia(mediaId: string): Promise<DownloadedMedia> {
    return this.shared.downloadMedia(mediaId);
  }
  getOwnJid(): string | null {
    return this.shared.getOwnJid();
  }
  onMessage(handler: MessageHandler): void {
    if (this.receiveInbound) {
      this.shared.onMessage(handler);
    }
  }
  onConnectionUpdate(handler: ConnectionHandler): void {
    this.shared.onConnectionUpdate(handler);
  }
  onEvent(handler: WaEventHandler): void {
    this.shared.onEvent(handler);
  }
  deliverInbound(wire: InboundWireMessage): Promise<boolean> {
    return this.shared.deliverInbound(wire);
  }
  healthCheck(): Promise<TransportHealth> {
    return this.shared.healthCheck();
  }
}

async function closeTransportCleanly(t: MessagingTransport): Promise<void> {
  if (t instanceof EvolutionTransport) {
    await t.close();
  } else if (t instanceof CompositeMessagingTransport) {
    await t.closeCleanly();
  } else {
    await t.disconnect();
  }
}

function extractEvolutionTransport(
  t: MessagingTransport | null,
): EvolutionTransport | null {
  if (!t) return null;
  if (t instanceof EvolutionTransport) return t;
  if (t instanceof CompositeMessagingTransport && t.wa instanceof EvolutionTransport) {
    return t.wa;
  }
  return null;
}

export async function routeViewingNotification(
  n: ViewingNotification,
  deps: {
    getSenders: (userId: string) => ViewingSenders | undefined;
    hasLiveTransport: (userId: string) => boolean;
    backlog: Pick<ViewingNotifyBacklog, 'push'>;
    durableHandoff?: boolean;
    deliver?: (n: ViewingNotification, s: ViewingSenders) => Promise<void>;
  },
): Promise<'delivered' | 'backlogged' | 'ignored'> {
  const senders = deps.getSenders(n.userId);
  if (!senders) return 'ignored';
  if (!deps.hasLiveTransport(n.userId)) {
    if (deps.durableHandoff) {
      throw new Error('viewing agent transport unavailable');
    }
    await deps.backlog.push(n);
    return 'backlogged';
  }
  await (deps.deliver ?? handleViewingNotification)(n, senders);
  return 'delivered';
}

export async function routeAgentMessage(
  msg: AgentMessage,
  deps: {
    getSenders: (userId: string) => ViewingSenders | undefined;
    getPersonalJid: (userId: string) => string | undefined;
    hasLiveTransport: (userId: string) => boolean;
    sendTemplate?: (jid: string, text: string) => Promise<void>;
    fallbackEmail?: (userId: string, text: string) => Promise<void>;
  },
): Promise<'delivered' | 'dropped' | 'ignored'> {
  const senders = deps.getSenders(msg.userId);
  const jid = deps.getPersonalJid(msg.userId);
  if (!senders || !jid) return 'ignored';
  if (!deps.hasLiveTransport(msg.userId)) return 'dropped';
  try {
    await senders.sendToJid(jid, msg.text);
    return 'delivered';
  } catch (err) {
    if (isOutsideWindowError(err) && deps.sendTemplate) {
      try {
        await deps.sendTemplate(jid, msg.text);
        return 'delivered';
      } catch {
        // fall through to email
      }
    }
    if (deps.fallbackEmail) {
      try {
        await deps.fallbackEmail(msg.userId, msg.text);
        return 'delivered';
      } catch {
        // rethrow original transport error
      }
    }
    throw err;
  }
}

export interface WaOutboundHandoffData {
  userId: string;
  orgId: string | null;
  command: OutboundCommand;
}

export interface ViewingNotificationHandoffData {
  notification: ViewingNotification;
}

export interface MessagingRuntimeHandle {
  isEnabled(): boolean;
  deliverWaOutbound(data: WaOutboundHandoffData): Promise<void>;
  deliverViewingNotification(data: ViewingNotificationHandoffData): Promise<void>;
  deliverDeferredEscalation(
    userId: string,
    text: string,
  ): Promise<'delivered' | 'dropped' | 'ignored'>;
  reload(): Promise<void>;
  stop(): Promise<void>;
}

export interface StartMessagingModuleDeps {
  redisUrl: string;
  enqueueDeferredEscalation: (
    job: { userId: string; summary: string },
    deferUntil: number,
  ) => Promise<void>;
  logger?: pino.Logger;
  /** Set true when the host worker already subscribes to `reeltor:settings:invalidated` and calls `messaging.reload()`. */
  skipSettingsSubscription?: boolean;
}

interface ActiveSessionRuntime {
  config: MessagingRuntimeConfig;
  deliverWaOutbound: (data: WaOutboundHandoffData) => Promise<void>;
  deliverViewingNotification: (data: ViewingNotificationHandoffData) => Promise<void>;
  deliverDeferredEscalation: (
    userId: string,
    text: string,
  ) => Promise<'delivered' | 'dropped' | 'ignored'>;
  stop: () => Promise<void>;
}

const AGENT_RETRY_MS = 60_000;
const BOOT_RETRY_MS = 30_000;

/** Undo setup in reverse order: listeners, then transports, then Redis. */
async function runCleanups(fns: Array<() => Promise<void>>): Promise<void> {
  for (const fn of fns.splice(0).reverse()) {
    await fn().catch(() => {});
  }
}

async function bootActiveMessaging(
  config: MessagingRuntimeConfig,
  deps: StartMessagingModuleDeps,
  log: pino.Logger,
  /** Owned by the caller so a boot that throws halfway can still be undone. */
  cleanupFns: Array<() => Promise<void>>,
): Promise<ActiveSessionRuntime> {
  const registerCleanup = (fn: () => Promise<void>) => cleanupFns.push(fn);
  let stopping = false;

  const makeRedisClient = (label: string): IORedis => {
    const client = new IORedis(deps.redisUrl, { maxRetriesPerRequest: null });
    client.on('error', (err) => {
      log.error({ err: toLogSafeError(err), redisClient: label }, 'messaging redis error');
    });
    return client;
  };

  const pubRedis = makeRedisClient('pub');
  const subRedis = makeRedisClient('control-sub');
  const inboundSubRedis = makeRedisClient('inbound-sub');
  const patternSubRedis = makeRedisClient('pattern-sub');

  const telegramSubRedis = makeRedisClient('telegram-sub');
  registerCleanup(async () => {
    await Promise.allSettled([
      pubRedis.quit(),
      subRedis.quit(),
      inboundSubRedis.quit(),
      telegramSubRedis.quit(),
      patternSubRedis.quit(),
    ]);
  });

  const publisher = new WaControlPublisher(pubRedis);
  const subscriber = new WaControlSubscriber(subRedis);
  const inboundSubscriber = new WaInboundSubscriber(inboundSubRedis);
  // Separate subscriber: handlers are keyed by user, so sharing one would let
  // webhook-mode Telegram replace the same agent's WhatsApp handler.
  const telegramSubscriber = new WaInboundSubscriber(telegramSubRedis);

  const liveTransports = new Map<string, MessagingTransport>();
  const sharedTelegramByToken = new Map<string, TelegramTransport>();
  let telegramInboundClaimed = false;
  registerCleanup(async () => {
    // Use close() on EvolutionTransport so SIGTERM and settings reloads NEVER
    // log out the agent's paired WhatsApp phone.
    await Promise.allSettled(
      Array.from(liveTransports.values()).map((t) => closeTransportCleanly(t)),
    );
    liveTransports.clear();
    await Promise.allSettled(
      Array.from(sharedTelegramByToken.values()).map((tg) => tg.disconnect()),
    );
    sharedTelegramByToken.clear();
  });
  const agentsWithWaInbound = new Set<string>();
  const viewingSenders = new Map<string, ViewingSenders>();
  const waOutboundHandlers = new Map<
    string,
    (command: OutboundCommand) => Promise<void>
  >();
  const agentPersonalJids = new Map<string, string>();
  const wiredAgents = new Set<string>();
  const hydrationNegativeCache = new Map<string, number>();

  const { primary: llm, escalation: escalationLlm } = await makeMessagingLlmAsync(log);

  let liveAppUrl = process.env.PUBLIC_URL?.trim() || process.env.APP_URL?.trim() || '';
  let livePrimaryAgent = process.env.PRIMARY_AGENT ?? '';
  try {
    if (typeof getSettings === 'function') {
      const appSettings = await getSettings(['APP_URL', 'PRIMARY_AGENT']);
      if (appSettings.APP_URL?.trim()) liveAppUrl = appSettings.APP_URL.trim();
      if (appSettings.PRIMARY_AGENT?.trim()) {
        livePrimaryAgent = appSettings.PRIMARY_AGENT.trim();
      }
    }
  } catch {
    // Fall back to process.env.
  }
  const publicOrigin = liveAppUrl.replace(/\/+$/, '');

  const inboundBacklog = new WaInboundBacklog(pubRedis);
  const backlogDrainer = new InboundBacklogDrainer({
    backlog: inboundBacklog,
    dispatch: async (userId, message) => {
      const t = liveTransports.get(userId);
      if (!t?.deliverInbound) return false;
      return await t.deliverInbound(message);
    },
    onError: (err, ctx) =>
      log.error({ err: toLogSafeError(err), userId: ctx.userId }, 'inbound backlog drain failed'),
  });

  const viewingBacklog = new ViewingNotifyBacklog(pubRedis);
  const viewingBacklogDrainer = new ViewingBacklogDrainer({
    backlog: viewingBacklog,
    dispatch: (userId, n) =>
      dispatchBackloggedViewingNotification(userId, n, {
        getSenders: (id) => viewingSenders.get(id),
        hasLiveTransport: (id) => !!liveTransports.get(id),
      }),
    onError: (err, ctx) =>
      log.error({ err: toLogSafeError(err), ...ctx }, 'viewing-backlog drain failed'),
  });

  /**
   * Ensure at most ONE `TelegramTransport` exists per `botToken` across the
   * entire worker process so multi-agent workspaces never trigger Telegram
   * `409 Conflict` polling storms.
   */
  async function getOrStartSharedTelegram(
    agentUserId: string,
  ): Promise<TelegramTransport | null> {
    if (!config.telegramEnabled || !config.telegramBotToken) return null;
    const existing = sharedTelegramByToken.get(config.telegramBotToken);
    if (existing) return existing;
    const webhookUrl =
      config.telegramWebhookUrl ?? `${publicOrigin}/api/telegram/webhook`;
    // The web route rejects every update without a secret and Telegram only
    // calls HTTPS, so an incomplete webhook setup polls instead of going deaf.
    const useWebhook =
      config.telegramMode === 'webhook' &&
      Boolean(config.telegramWebhookSecret) &&
      webhookUrl.startsWith('https://');
    if (config.telegramMode === 'webhook' && !useWebhook) {
      log.warn(
        'TELEGRAM_MODE=webhook needs TELEGRAM_WEBHOOK_SECRET and a public https:// URL; polling instead',
      );
    }
    const telegram = new TelegramTransport({
      botToken: config.telegramBotToken,
      userId: agentUserId,
      mode: useWebhook ? 'webhook' : 'polling',
      subscriber: useWebhook
        ? {
            onInbound: (uid, handler) =>
              telegramSubscriber.onInbound(uid, async (wire) => {
                if (wire.channel === 'telegram') {
                  await handler(wire);
                } else if (!agentsWithWaInbound.has(uid)) {
                  // This subscription makes the publisher believe somebody took
                  // the message; keep it for when WhatsApp is back.
                  await inboundBacklog.push(uid, wire);
                }
              }),
            offInbound: (uid) => telegramSubscriber.offInbound(uid),
          }
        : undefined,
      escalationChatId: config.telegramEscalationChatId,
      onError: (err) =>
        log.warn({ err: toLogSafeError(err) }, 'telegram polling error'),
    });
    await telegram.connect();
    sharedTelegramByToken.set(config.telegramBotToken, telegram);
    if (useWebhook) {
      await telegram
        .setWebhook(webhookUrl, config.telegramWebhookSecret ?? undefined)
        .catch((err) =>
          log.error({ err: toLogSafeError(err) }, 'telegram setWebhook failed'),
        );
    }
    return telegram;
  }

  async function createWaTransportForAgent(
    agentUserId: string,
    agentId: string,
    session: {
      phoneNumberId: string | null;
      displayPhoneNumber: string | null;
    },
  ): Promise<MessagingTransport | null> {
    if (config.waTransport === 'meta-cloud') {
      const phoneNumberId = session.phoneNumberId ?? config.metaPhoneNumberId;
      const displayPhone =
        session.displayPhoneNumber ?? config.metaDisplayPhoneNumber;
      const ownJid = e164ToJid(displayPhone) ?? `${phoneNumberId}@s.whatsapp.net`;
      if (!phoneNumberId || !config.metaAccessToken) {
        throw new Error(`Meta Cloud API credentials incomplete for ${agentUserId}`);
      }
      const transport = new MetaCloudTransport({
        userId: agentUserId,
        ownJid,
        subscriber: inboundSubscriber,
        phoneNumberId,
        accessToken: config.metaAccessToken,
        resolvePeerJid: (uid, provisional, wire) =>
          resolveCanonicalBuyerJid(uid, provisional, wire.businessScopedUserId),
        wrapDispatch: (fn) => runWithWorkspaceScopeMemo(fn),
      });
      await transport.connect();
      return transport;
    }

    if (config.waTransport === 'evolution') {
      if (!config.evolutionApiUrl || !config.evolutionApiKey) {
        throw new Error(`Evolution API credentials incomplete for ${agentUserId}`);
      }
      const instanceName = `${config.evolutionInstancePrefix}_${agentUserId.slice(0, 8)}`;
      const ownJid =
        e164ToJid(session.displayPhoneNumber) ?? `${agentId}@s.whatsapp.net`;
      const transport = new EvolutionTransport({
        userId: agentUserId,
        ownJid,
        subscriber: inboundSubscriber,
        apiUrl: config.evolutionApiUrl,
        apiKey: config.evolutionApiKey,
        instanceName,
        webhookUrl: publicOrigin
          ? `${publicOrigin}/api/whatsapp/evolution/webhook`
          : undefined,
        resolvePeerJid: (uid, provisional, wire) =>
          resolveCanonicalBuyerJid(uid, provisional, wire.businessScopedUserId),
        wrapDispatch: (fn) => runWithWorkspaceScopeMemo(fn),
      });
      transport.onEvent((evt) => {
        void publisher.publishEvent(agentUserId, evt).catch(() => {});
      });
      await transport.connect();
      return transport;
    }

    if (config.waTransport === 'fake') {
      const fake = new FakeTransport({ ownJid: `${agentId}@s.whatsapp.net` });
      await fake.connect();
      return fake;
    }

    return null;
  }

  async function createTransportForAgent(
    agentUserId: string,
    agentId: string,
    agentSlug: string,
    session: {
      phoneNumberId: string | null;
      displayPhoneNumber: string | null;
    },
  ): Promise<MessagingTransport> {
    let waTransport: MessagingTransport | null = null;
    if (config.waTransport !== 'disabled') {
      try {
        waTransport = await createWaTransportForAgent(agentUserId, agentId, session);
      } catch (err) {
        // If Telegram is also enabled, let Telegram run even if this agent's
        // WhatsApp session isn't paired yet.
        if (!config.telegramEnabled) throw err;
        log.warn(
          { err: toLogSafeError(err), agentUserId },
          'WhatsApp transport skipped for agent; continuing with Telegram',
        );
      }
    }

    if (waTransport) agentsWithWaInbound.add(agentUserId);
    let sharedTelegram: TelegramTransport | null;
    try {
      sharedTelegram = await getOrStartSharedTelegram(agentUserId);
    } catch (err) {
      // The caller retries the whole agent; do not leave a half-wired WhatsApp
      // listener behind.
      agentsWithWaInbound.delete(agentUserId);
      if (waTransport) await closeTransportCleanly(waTransport);
      throw err;
    }
    let claimTelegramInbound = false;
    if (sharedTelegram && !telegramInboundClaimed) {
      if (!livePrimaryAgent || agentSlug === livePrimaryAgent) {
        telegramInboundClaimed = true;
        claimTelegramInbound = true;
      }
    }

    if (waTransport && sharedTelegram) {
      return new CompositeMessagingTransport({
        wa: waTransport,
        telegram: sharedTelegram,
        attachTelegramInbound: claimTelegramInbound,
      });
    }
    if (waTransport) {
      return waTransport;
    }
    if (sharedTelegram) {
      return new SharedTelegramOutboundProxy(sharedTelegram, claimTelegramInbound);
    }

    const fake = new FakeTransport({ ownJid: `${agentId}@s.whatsapp.net` });
    await fake.connect();
    return fake;
  }

  const agents = await db
    .select({
      ...getTableColumns(agentProfile),
      isDemo: users.isDemo,
    })
    .from(agentProfile)
    .innerJoin(users, eq(agentProfile.userId, users.id))
    .orderBy(asc(agentProfile.createdAt));
  type AgentRow = (typeof agents)[number];

  // Same fallback as the web webhook: a slug that matches nobody (typo, renamed
  // profile) must not leave the bot polling with no agent behind it.
  if (livePrimaryAgent && !agents.some((a) => a.slug === livePrimaryAgent)) {
    log.warn({ primaryAgent: livePrimaryAgent }, 'PRIMARY_AGENT matches no agent; using the oldest');
    livePrimaryAgent = '';
  }

  async function wireAgent(agent: AgentRow): Promise<void> {
    if (wiredAgents.has(agent.userId)) return;
    if (!(await resolveSelectedWaServiceAccess(agent.userId))) return;
    wiredAgents.add(agent.userId);
    try {
      const loadWaSession = async () => {
        const [s] = await db
          .select({
            phoneNumberId: whatsappSessions.phoneNumberId,
            displayPhoneNumber: whatsappSessions.displayPhoneNumber,
          })
          .from(whatsappSessions)
          .where(eq(whatsappSessions.userId, agent.userId))
          .limit(1);
        return s ?? { phoneNumberId: null, displayPhoneNumber: null };
      };

      const loadPersonalE164 = async (): Promise<string | null> => {
        const [p] = await db
          .select({ personalWhatsappE164: agentProfile.personalWhatsappE164 })
          .from(agentProfile)
          .where(eq(agentProfile.userId, agent.userId))
          .limit(1);
        return p?.personalWhatsappE164 ?? agent.personalWhatsappE164 ?? null;
      };

      const [u] = await db
        .select({ email: users.email })
        .from(users)
        .where(eq(users.id, agent.userId))
        .limit(1);

      let engine: Engine | null = null;
      let liveTransport: MessagingTransport | null = null;

      const startSession = async (): Promise<MessagingTransport> => {
        if (liveTransport) return liveTransport;
        const session = await loadWaSession();
        const transport = await createTransportForAgent(
          agent.userId,
          agent.id,
          agent.slug,
          session,
        );
        const ownJid =
          transport.getOwnJid() ??
          e164ToJid(session.displayPhoneNumber) ??
          `${agent.id}@s.whatsapp.net`;

        const personalE164 = await loadPersonalE164();
        const escalation: EscalationTarget = pickEscalationTarget({
          ownJid,
          personalE164,
        });

        liveTransport = transport;
        transport.onConnectionUpdate((up) => {
          if (up.state === 'closed') {
            liveTransport = null;
            liveTransports.delete(agent.userId);
            backlogDrainer.unregister(agent.userId);
            viewingBacklogDrainer.unregister(agent.userId);
          }
        });

        if (!engine) {
          engine = buildAgentEngine({
            userId: agent.userId,
            agentLocale: pickAgentLocale(agent.languages),
            agentTimezone: agent.timezone ?? null,
            agentWorkOwnJid: ownJid,
            agentPersonalJid: escalation.personalJid,
            transport,
            llm,
            escalationLlm,
            contextLabelForBuyer: createDrizzleContextLabel(agent.userId),
            leadPrefsForBuyer: createDrizzleLeadPrefs(agent.userId),
            agentName: agent.displayName,
            aiName: agent.aiName ?? null,
            appUrl: publicOrigin,
            inboxBaseUrl: publicOrigin,
            sameNumberMode: escalation.sameNumberMode,
            escalationTemplate: resolveEscalationTemplate(),
            agentEmail: u?.email ?? undefined,
            onError: (err) =>
              log.error(
                { err: toLogSafeError(err), agentSlug: agent.slug },
                'messaging side effect failed',
              ),
            debounce: { windowMs: 3000 },
            logger: log,
            isDemo: agent.isDemo === true,
            commandRedis: pubRedis,
            enqueueDeferredEscalation: deps.enqueueDeferredEscalation,
          });
          engine.attach();
        } else {
          engine.rebind(transport);
          engine.rebindIdentity({
            agentWorkOwnJid: ownJid,
            agentPersonalJid: escalation.personalJid,
            escalateViaWhatsApp: !escalation.sameNumberMode,
          });
        }

        liveTransports.set(agent.userId, transport);
        void backlogDrainer.register(agent.userId);
        void viewingBacklogDrainer.register(agent.userId);
        return transport;
      };

      const bootSession = await loadWaSession();
      const canEagerStart =
        config.waTransport === 'fake' ||
        config.telegramEnabled ||
        (config.waTransport === 'meta-cloud' &&
          Boolean(
            (bootSession.phoneNumberId ?? config.metaPhoneNumberId) &&
              config.metaAccessToken,
          )) ||
        (config.waTransport === 'evolution' &&
          Boolean(config.evolutionApiUrl && config.evolutionApiKey && bootSession.displayPhoneNumber));

      if (canEagerStart) {
        await startSession();
      }

      await attachWaControlBridge({
        userId: agent.userId,
        subscriber,
        publisher,
        startSession,
        onConnected: (workJid) => markWaConnected(agent.userId, workJid),
        onDisconnected: async (reason) => {
          // Shutdown and settings reloads close transports too; the phone is
          // still paired, so do not report it as disconnected.
          if (stopping) return;
          await markWaDisconnected(agent.userId, reason);
        },
        getLiveTransport: () => liveTransport,
        onTransportCleared: () => {
          // Explicit user-initiated disconnect via POST /api/whatsapp/disconnect:
          // log out the Evolution API session cleanly.
          const evo = extractEvolutionTransport(liveTransport);
          liveTransport = null;
          liveTransports.delete(agent.userId);
          if (evo) {
            void evo.logout().catch((err) => {
              log.warn(
                { err: toLogSafeError(err), userId: agent.userId },
                'evolution explicit logout failed',
              );
            });
          }
        },
        agentPersonalE164: bootSession.displayPhoneNumber ?? undefined,
        logger: log,
      });

      const outboundRecorder = new DrizzleMessageRecorder(agent.userId);
      waOutboundHandlers.set(
        agent.userId,
        createDurableWaOutboundHandler({
          userId: agent.userId,
          messages: outboundRecorder,
          getTransport: () => liveTransport,
          hasServiceAccess: resolveWaServiceAccess,
          manualDelivery: runManualOutboundDelivery,
          billing: {
            reserve: (logicalRef, target) =>
              reserveFirstTouchCredit({
                operationKey: logicalRef,
                runnerUserId: agent.userId,
                conversationId: target.conversationId,
                buyerJid: target.buyerJid,
              }),
            begin: beginFirstTouchDelivery,
            providerStarted: markFirstTouchProviderStarted,
            succeed: succeedFirstTouchCredit,
            unknown: markFirstTouchDeliveryUnknown,
            fail: failFirstTouchCredit,
          },
          markFailed: (messageId, errorCode) =>
            outboundRecorder.markOutboundFailed(messageId, errorCode),
          reengageTemplate: resolveReengageTemplate(),
          logger: log,
        }),
      );

      viewingSenders.set(
        agent.userId,
        createViewingSenders({
          assignedUserId: agent.userId,
          sendToJid: (jid, text) =>
            sendAgentTextWithLiveTransport(() => liveTransport, jid, text),
          sendBuyerText: async (buyerJid, text) => {
            const t = liveTransport;
            if (!t || !t.getOwnJid()) {
              throw new Error('viewing buyer transport unavailable');
            }
            if (t.sendTextTracked) {
              return await t.sendTextTracked(buyerJid, text);
            }
            await t.sendText(buyerJid, text);
            return { providerMessageId: null };
          },
        }),
      );

      const personalJid = agent.personalWhatsappE164
        ? e164ToJid(agent.personalWhatsappE164)
        : null;
      if (personalJid) {
        agentPersonalJids.set(agent.userId, personalJid);
      }
    } catch (err) {
      wiredAgents.delete(agent.userId);
      waOutboundHandlers.delete(agent.userId);
      throw err;
    }
  }

  // Prioritize PRIMARY_AGENT first so it claims shared Telegram inbound when configured.
  const orderedAgents = livePrimaryAgent
    ? [...agents].sort((a, b) =>
        a.slug === livePrimaryAgent ? -1 : b.slug === livePrimaryAgent ? 1 : 0,
      )
    : agents;

  const failedAgents = new Map<string, AgentRow>();
  for (const agent of orderedAgents) {
    try {
      await wireAgent(agent);
    } catch (err) {
      failedAgents.set(agent.userId, agent);
      log.error(
        { err: toLogSafeError(err), agentSlug: agent.slug, userId: agent.userId },
        'messaging agent wiring failed — continuing with others',
      );
    }
  }

  // The Evolution sidecar often starts after the worker, and Telegram or Meta
  // can be briefly unreachable at boot. Keep trying instead of staying silent
  // until someone restarts the container.
  let retryingAgents = false;
  const agentRetryTimer = setInterval(async () => {
    if (retryingAgents || failedAgents.size === 0) return;
    retryingAgents = true;
    try {
      for (const [userId, agent] of failedAgents) {
        if (stopping) return;
        try {
          await wireAgent(agent);
          failedAgents.delete(userId);
          log.info({ userId }, 'messaging agent wired after retry');
        } catch (err) {
          log.warn({ err: toLogSafeError(err), userId }, 'messaging agent retry failed');
        }
      }
    } finally {
      retryingAgents = false;
    }
  }, AGENT_RETRY_MS);
  registerCleanup(async () => {
    stopping = true;
    clearInterval(agentRetryTimer);
  });

  const agentMsgPattern = agentMessagePattern();
  const cmdPattern = commandsPattern();
  await patternSubRedis.psubscribe(agentMsgPattern, cmdPattern);
  patternSubRedis.on('pmessage', async (pattern, channel, payload) => {
    if (pattern === agentMsgPattern) {
      try {
        const msg = JSON.parse(payload);
        if (!isAgentMessage(msg)) return;
        const result = await routeAgentMessage(msg, {
          getSenders: (id) => viewingSenders.get(id),
          getPersonalJid: (id) => agentPersonalJids.get(id),
          hasLiveTransport: (id) => !!liveTransports.get(id),
        });
        if (result === 'dropped') {
          await deps
            .enqueueDeferredEscalation(
              { userId: msg.userId, summary: msg.text },
              Date.now(),
            )
            .catch(() => {});
        }
      } catch (err) {
        log.error({ err: toLogSafeError(err) }, 'agent-message handling failed');
      }
      return;
    }

    if (pattern === cmdPattern) {
      const userId = hydrationTarget(
        channel,
        payload,
        {
          isWired: (id) => wiredAgents.has(id),
          isNegativeCached: (id, now) => {
            const until = hydrationNegativeCache.get(id);
            return until !== undefined && until > now;
          },
        },
        Date.now(),
      );
      if (!userId) return;
      try {
        const [row] = await db
          .select({ ...getTableColumns(agentProfile), isDemo: users.isDemo })
          .from(agentProfile)
          .innerJoin(users, eq(agentProfile.userId, users.id))
          .where(eq(agentProfile.userId, userId))
          .limit(1);
        if (!row) {
          hydrationNegativeCache.set(userId, Date.now() + 60_000);
          return;
        }
        await wireAgent(row);
      } catch (err) {
        log.error({ err: toLogSafeError(err), userId }, 'lazy agent hydration failed');
      }
    }
  });

  backlogDrainer.start();
  viewingBacklogDrainer.start();
  registerCleanup(async () => {
    backlogDrainer.stop();
    viewingBacklogDrainer.stop();
  });

  const WA_HEARTBEAT_KEY = heartbeatKey();
  const writeHeartbeat = async () => {
    try {
      await pubRedis.set(WA_HEARTBEAT_KEY, new Date().toISOString(), 'EX', 45);
    } catch (err) {
      log.error({ err: toLogSafeError(err) }, 'messaging heartbeat write failed');
    }
  };
  void writeHeartbeat();
  const hbTimer = setInterval(writeHeartbeat, 15_000);
  registerCleanup(async () => {
    clearInterval(hbTimer);
  });

  const escalationTpl = resolveEscalationTemplate();

  return {
    config,
    deliverWaOutbound: async (data) => {
      const handler = waOutboundHandlers.get(data.userId);
      if (!handler) throw new Error(`messaging agent ${data.userId} is not wired`);
      await handler(data.command);
    },
    deliverViewingNotification: async ({ notification }) => {
      let result: Awaited<ReturnType<typeof routeViewingNotification>> = 'ignored';
      const current = await deliverWithViewingAuthority(notification, async () => {
        result = await routeViewingNotification(notification, {
          getSenders: (id) => viewingSenders.get(id),
          hasLiveTransport: (id) => !!liveTransports.get(id),
          backlog: viewingBacklog,
          durableHandoff: true,
        });
      });
      if (!current) return;
      if (result === 'ignored') {
        throw new Error(`viewing agent ${notification.userId} is not wired`);
      }
    },
    deliverDeferredEscalation: (userId, text) =>
      routeAgentMessage(
        { userId, text },
        {
          getSenders: (id) => viewingSenders.get(id),
          getPersonalJid: (id) => agentPersonalJids.get(id),
          hasLiveTransport: (id) => !!liveTransports.get(id),
          sendTemplate: escalationTpl
            ? async (jid, body) => {
                const t = liveTransports.get(userId);
                if (!t?.sendTemplate) throw new Error('transport has no template send');
                await t.sendTemplate(jid, {
                  name: escalationTpl.name,
                  language: escalationTpl.language,
                  bodyParameters: [flattenTemplateBodyParam(body)],
                });
              }
            : undefined,
          fallbackEmail: async (uid, body) => {
            const [u] = await db
              .select({ email: users.email, locale: users.locale, name: users.name })
              .from(users)
              .where(eq(users.id, uid))
              .limit(1);
            if (!u?.email) throw new Error('agent has no email for escalation fallback');
            const locale = isLocale(u.locale) ? u.locale : defaultLocale;
            await notifyEscalation({
              to: u.email,
              agentDisplayName: u.name ?? '',
              agentLocale: locale,
              buyerName: null,
              summaryText: body,
              inboxHref: `${publicOrigin}/${locale}/app/inbox`,
            });
          },
        },
      ),
    stop: () => runCleanups(cleanupFns),
  };
}

/**
 * Start the embedded messaging module inside `apps/worker`.
 * Subscribes to `reeltor:settings:invalidated` so operators can configure
 * Telegram, Meta Cloud API, or Evolution API in the Settings UI and have the
 * worker activate them automatically without restarting containers.
 */
export async function startMessagingModule(
  deps: StartMessagingModuleDeps,
): Promise<MessagingRuntimeHandle> {
  const log =
    deps.logger ??
    pino({
      level: process.env.LOG_LEVEL ?? 'info',
      redact: [...MESSAGING_PINO_REDACT],
    });

  let active: ActiveSessionRuntime | null = null;
  let reloading: Promise<void> | null = null;
  let reloadQueued = false;
  let stopped = false;
  let bootRetryTimer: ReturnType<typeof setTimeout> | null = null;

  const reloadOnce = async (): Promise<void> => {
    const cleanupFns: Array<() => Promise<void>> = [];
    try {
      const nextConfig = await loadEffectiveMessagingConfig();
      if (active) {
        const previous = active;
        active = null;
        await previous.stop();
      }
      if (stopped) return;
      if (!nextConfig.externalMessagingEnabled) {
        log.info(
          { waTransport: nextConfig.waTransport, telegram: false },
          'messaging module disabled (web chat works natively; waiting for settings updates)',
        );
        return;
      }
      log.info(
        {
          waTransport: nextConfig.waTransport,
          telegram: nextConfig.telegramEnabled,
        },
        'starting embedded messaging module inside worker',
      );
      active = await bootActiveMessaging(nextConfig, deps, log, cleanupFns);
    } catch (err) {
      log.error({ err: toLogSafeError(err) }, 'messaging module boot/reload failed');
      await runCleanups(cleanupFns);
      if (!stopped) {
        bootRetryTimer = setTimeout(() => void reload(), BOOT_RETRY_MS);
      }
    }
  };

  const reload = (): Promise<void> => {
    if (bootRetryTimer) {
      clearTimeout(bootRetryTimer);
      bootRetryTimer = null;
    }
    // A change saved while a reload is running may have been read too early;
    // run once more afterwards so the last save always wins.
    if (reloading) {
      reloadQueued = true;
      return reloading;
    }
    reloading = (async () => {
      try {
        do {
          reloadQueued = false;
          await reloadOnce();
        } while (reloadQueued && !stopped);
      } finally {
        reloading = null;
      }
    })();
    return reloading;
  };

  await reload();

  // Listen for live settings updates from the web UI (`reeltor:settings:invalidated`)
  // unless the parent worker already owns the shared invalidation subscriber.
  let settingsSub: IORedis | null = null;
  if (!deps.skipSettingsSubscription) {
    settingsSub = new IORedis(deps.redisUrl, { maxRetriesPerRequest: null });
    settingsSub.on('error', (err) => {
      log.error({ err: toLogSafeError(err) }, 'settings-sub redis error');
    });
    await subscribeSettingsInvalidation(settingsSub, () => {
      invalidateSettingsCache();
      log.info('settings invalidated — reloading embedded messaging module');
      void reload();
    }).catch((err) => {
      log.warn(
        { err: toLogSafeError(err) },
        'failed to subscribe to settings invalidation channel',
      );
    });
  }

  return {
    isEnabled: () => active !== null,
    deliverWaOutbound: async (data) => {
      if (!active) {
        throw new Error('messaging module is disabled');
      }
      await active.deliverWaOutbound(data);
    },
    deliverViewingNotification: async (data) => {
      if (!active) {
        // When external messaging is disabled, viewing notifications are covered by email/inbox.
        return;
      }
      await active.deliverViewingNotification(data);
    },
    deliverDeferredEscalation: async (userId, text) => {
      if (!active) return 'ignored';
      return active.deliverDeferredEscalation(userId, text);
    },
    reload,
    stop: async () => {
      stopped = true;
      if (bootRetryTimer) {
        clearTimeout(bootRetryTimer);
        bootRetryTimer = null;
      }
      if (settingsSub) {
        await settingsSub.quit().catch(() => {});
        settingsSub = null;
      }
      if (reloading) await reloading;
      if (active) {
        await active.stop();
        active = null;
      }
    },
  };
}

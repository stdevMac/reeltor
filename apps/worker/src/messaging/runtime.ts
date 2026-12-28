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
import { and, asc, eq, getTableColumns, sql } from 'drizzle-orm';
import {
  agentProfile,
  conversations,
  db,
  getSettings,
  invalidateSettingsCache,
  jobOutbox,
  loadViewingNotice,
  loadWhatsappPairing,
  markWaConnected,
  markWaDisconnected,
  runWithWorkspaceScopeMemo,
  subscribeSettingsInvalidation,
  users,
  outsideThreadWorkspace,
  whatsappSessions,
  type WhatsappPairing,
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
import {
  notifyEscalation,
  notifyViewingNotice,
  type ViewingNoticeKind,
} from '@reeltor/storage-notify/notify';
import {
  commandsPattern,
  EvolutionTransport,
  FakeTransport,
  heartbeatKey,
  isTelegramPeerJid,
  MetaCloudTransport,
  NotSentError,
  ownsAddress,
  resolveMessagingConfig,
  SendRejectedError,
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
import type { ThreadResumePayload } from '../outbox-publisher.js';
import { buildAgentEngine, loadBuyerName } from './composition.js';
import { createDrizzleContextLabel } from './context-label-drizzle.js';
import { AGENT_NOTICES, type AgentIdentity, type Engine } from './engine.js';
import { evolutionWebhookUrl } from './evolution-webhook-url.js';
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
import { DrizzleMessageRecorder, loadOpenThread } from './message-recorder.js';
import { isOutsideWindowError } from './outside-window.js';
import { resolveReengageTemplate } from './reengage-template.js';
import {
  resolveSelectedWaServiceAccess,
  resolveWaServiceAccess,
} from './subscription-gate.js';
import { jidToE164 } from './transport/index.js';
import { resolveCanonicalBuyerJid } from './buyer-identity.js';
import {
  deliverIfStillOpen,
  recordAlertDelivered,
  type AgentAlert,
} from './agent-alerts.js';
import {
  createViewingSenders,
  isDeliverablePeerJid,
  sendAgentTextWithLiveTransport,
} from './viewing-buyer-sender.js';
import {
  deliverWithViewingAuthority,
  dispatchBackloggedViewingNotification,
} from './viewing-delivery-authority.js';
import {
  agentNoticeKind,
  buyerMustKnow,
  buyerNotToldMessage,
  buyerViewingMessage,
  handleViewingNotification,
  type ViewingSenders,
} from './viewing-notify-subscriber.js';
import type { AlertEmail } from './formatter.js';
import { createThreadResumeHandler } from './thread-resume.js';
import {
  sendThrough,
  type SendArgs,
  type SendMethod,
  type SendResult,
} from './send-through.js';
import { createThreadRouting, createThreadTransport } from './thread-transport.js';
import { isOpenQuestion } from './unanswered.js';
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
  /** Null while WhatsApp is not up; Telegram works meanwhile. */
  wa: MessagingTransport | null;
  readonly telegram: TelegramTransport;
  private readonly attachTelegramInbound: boolean;
  private readonly messageHandlers: MessageHandler[] = [];
  private readonly connectionHandlers: ConnectionHandler[] = [];

  constructor(opts: {
    wa: MessagingTransport | null;
    telegram: TelegramTransport;
    attachTelegramInbound: boolean;
  }) {
    this.wa = opts.wa;
    this.telegram = opts.telegram;
    this.attachTelegramInbound = opts.attachTelegramInbound;
  }

  get kind(): MessagingTransport['kind'] {
    return this.wa?.kind ?? this.telegram.kind;
  }

  attachWhatsapp(wa: MessagingTransport): void {
    this.wa = wa;
    for (const handler of this.messageHandlers) wa.onMessage(handler);
    for (const handler of this.connectionHandlers) wa.onConnectionUpdate(handler);
  }

  private pickForPeer(peerId: string): MessagingTransport {
    if (isTelegramPeerJid(peerId)) return this.telegram;
    if (!this.wa) throw new NotSentError('WhatsApp is not connected');
    return this.wa;
  }

  canReach(peerId: string): boolean {
    return (
      isTelegramPeerJid(peerId) ||
      (this.wa !== null && ownsAddress(this.wa.kind, peerId))
    );
  }

  async connect(): Promise<void> {
    // Both underlying transports are already connected before wrapping.
  }

  get link(): (() => Promise<void>) | undefined {
    const { wa } = this;
    return wa?.link && (() => wa.link!());
  }

  /** Clean detach without logging out Evolution or tearing down shared Telegram. */
  async closeCleanly(): Promise<void> {
    if (this.wa) await closeTransportCleanly(this.wa);
  }

  async disconnect(): Promise<void> {
    await this.closeCleanly();
  }

  private async send<K extends SendMethod>(
    method: K,
    ...args: SendArgs<K>
  ): Promise<SendResult<K>> {
    return sendThrough(this.pickForPeer(args[0]), method, ...args);
  }

  sendText(peerId: string, text: string): Promise<void> {
    return this.send('sendText', peerId, text);
  }

  sendTextTracked(peerId: string, text: string): Promise<OutboundTextReceipt> {
    return this.send('sendTextTracked', peerId, text);
  }

  sendTemplate(
    peerId: string,
    input: { name: string; language: string; bodyParameters: string[] },
  ): Promise<OutboundTextReceipt | void> {
    return this.send('sendTemplate', peerId, input);
  }

  sendInteractive(peerId: string, payload: unknown): Promise<void> {
    return this.send('sendInteractive', peerId, payload);
  }

  sendCarousel(
    peerId: string,
    bodyText: string,
    cards: CarouselCard[],
  ): Promise<void> {
    return this.send('sendCarousel', peerId, bodyText, cards);
  }

  sendImage(peerId: string, link: string, caption?: string): Promise<void> {
    return this.send('sendImage', peerId, link, caption);
  }

  sendImageTracked(
    peerId: string,
    link: string,
    caption?: string,
  ): Promise<OutboundTextReceipt> {
    return this.send('sendImageTracked', peerId, link, caption);
  }

  sendAudio(peerId: string, link: string): Promise<void> {
    return this.send('sendAudio', peerId, link);
  }

  sendAudioTracked(peerId: string, link: string): Promise<OutboundTextReceipt> {
    return this.send('sendAudioTracked', peerId, link);
  }

  sendVideo(peerId: string, link: string, caption?: string): Promise<void> {
    return this.send('sendVideo', peerId, link, caption);
  }

  sendTyping(peerId: string): Promise<void> {
    return this.send('sendTyping', peerId);
  }

  sendTypingStop(peerId: string): Promise<void> {
    return this.send('sendTypingStop', peerId);
  }

  sendRead(peerId: string, messageId: string): Promise<void> {
    return this.send('sendRead', peerId, messageId);
  }

  async downloadMedia(mediaId: string): Promise<DownloadedMedia> {
    // Meta Cloud media IDs are purely numeric; Telegram file_ids are alphanumeric/base64url.
    const preferWa = /^\d+$/.test(mediaId);
    const ordered = preferWa ? [this.wa, this.telegram] : [this.telegram, this.wa];
    let lastErr: unknown;
    for (const candidate of ordered) {
      if (!candidate?.downloadMedia) continue;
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
    return this.wa?.getOwnJid() ?? this.telegram.getOwnJid();
  }

  onMessage(handler: MessageHandler): void {
    this.messageHandlers.push(handler);
    this.wa?.onMessage(handler);
    if (this.attachTelegramInbound) {
      this.telegram.onMessage(handler);
    }
  }

  onConnectionUpdate(handler: ConnectionHandler): void {
    this.connectionHandlers.push(handler);
    this.wa?.onConnectionUpdate(handler);
  }

  onEvent(handler: WaEventHandler): void {
    this.wa?.onEvent?.(handler);
  }

  async deliverInbound(wire: InboundWireMessage): Promise<boolean> {
    const target =
      wire.channel === 'telegram' || isTelegramPeerJid(wire.fromE164)
        ? this.telegram
        : this.wa;
    if (!target?.deliverInbound) return false;
    return target.deliverInbound(wire);
  }

  async healthCheck(): Promise<TransportHealth> {
    const waHealth = await this.wa?.healthCheck();
    if (waHealth?.ok) return waHealth;
    const tgHealth = await this.telegram.healthCheck();
    return tgHealth.ok ? tgHealth : (waHealth ?? tgHealth);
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

/** The transport that can write to this person right now, if any. */
function transportFor(
  t: MessagingTransport | null | undefined,
  jid: string | undefined,
): MessagingTransport | null {
  if (!t || !jid) return null;
  if (t instanceof CompositeMessagingTransport) return t.canReach(jid) ? t : null;
  return ownsAddress(t.kind, jid) ? t : null;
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

/** Without WhatsApp the agent is told by email, and a new request has its own. */
export function alreadyEmailed(
  { notification, emailedSeparately }: ViewingNotificationHandoffData,
  config: Pick<MessagingRuntimeConfig, 'waTransport'>,
): boolean {
  return (
    emailedSeparately === true &&
    notification.kind === 'agent_new_request' &&
    config.waTransport === 'disabled'
  );
}

export async function routeAgentMessage(
  msg: AgentMessage,
  deps: {
    getSenders: (userId: string) => ViewingSenders | undefined;
    getPersonalJid: (
      userId: string,
    ) => string | undefined | Promise<string | undefined>;
    hasLiveTransport: (userId: string, jid: string) => boolean;
    sendTemplate?: (jid: string, text: string) => Promise<string | null>;
    fallbackEmail?: (userId: string, text: string) => Promise<void>;
    /** The agent's phone has it, under this provider message id. */
    onSent?: (providerMessageId: string) => Promise<void>;
  },
): Promise<'delivered' | 'dropped' | 'ignored'> {
  const senders = deps.getSenders(msg.userId);
  const jid = await deps.getPersonalJid(msg.userId);
  if (!senders || !jid || !deps.hasLiveTransport(msg.userId, jid)) {
    // No personal number is a normal setup: those agents are told by email.
    if (deps.fallbackEmail) {
      await deps.fallbackEmail(msg.userId, msg.text);
      return 'delivered';
    }
    return senders && jid ? 'dropped' : 'ignored';
  }
  // A lost id must not make the caller send the message again.
  const sent = async (id: string | null | void): Promise<'delivered'> => {
    if (id) await deps.onSent?.(id).catch(() => {});
    return 'delivered';
  };
  try {
    return await sent(await senders.sendToJid(jid, msg.text));
  } catch (err) {
    if (isOutsideWindowError(err) && deps.sendTemplate) {
      try {
        return await sent(await deps.sendTemplate(jid, msg.text));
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
  /** The outbox emails the agent about this one itself. */
  emailedSeparately?: boolean;
}

export interface MessagingRuntimeHandle {
  isEnabled(): boolean;
  deliverWaOutbound(data: WaOutboundHandoffData): Promise<void>;
  deliverThreadResume(data: ThreadResumePayload): Promise<void>;
  /** The queue stopped trying: tell the agent if a buyer is still waiting. */
  giveUpThreadResume(data: ThreadResumePayload): Promise<void>;
  deliverViewingNotification(data: ViewingNotificationHandoffData): Promise<void>;
  /** The queue stopped trying: tell the agent if a buyer was not told. */
  giveUpViewingNotification(data: ViewingNotificationHandoffData): Promise<void>;
  deliverDeferredEscalation(alert: AgentAlert): Promise<void>;
  reload(): Promise<void>;
  stop(): Promise<void>;
}

export interface StartMessagingModuleDeps {
  redisUrl: string;
  enqueueDeferredEscalation: (
    job: AgentAlert,
    deferUntil: number,
  ) => Promise<void>;
  logger?: pino.Logger;
  /** Set true when the host worker already subscribes to `reeltor:settings:invalidated` and calls `messaging.reload()`. */
  skipSettingsSubscription?: boolean;
}

interface ActiveSessionRuntime {
  config: MessagingRuntimeConfig;
  deliverWaOutbound: (data: WaOutboundHandoffData) => Promise<void>;
  deliverThreadResume: (data: ThreadResumePayload) => Promise<void>;
  deliverViewingNotification: (data: ViewingNotificationHandoffData) => Promise<void>;
  deliverDeferredEscalation: (alert: AgentAlert) => Promise<void>;
  stop: () => Promise<void>;
}

const AGENT_RETRY_MS = 60_000;
const BOOT_RETRY_MS = 30_000;

/** Below the shortest container stop grace period we ship (30s). */
const DRAIN_TIMEOUT_MS = 20_000;

async function loadPublicOrigin(): Promise<string> {
  let url = process.env.PUBLIC_URL?.trim() || process.env.APP_URL?.trim() || '';
  try {
    if (typeof getSettings === 'function') {
      url = (await getSettings(['APP_URL'])).APP_URL?.trim() || url;
    }
  } catch {
    // Fall back to process.env.
  }
  return url.replace(/\/+$/, '');
}

async function emailAgentEscalation(
  userId: string,
  email: AlertEmail | undefined,
  publicOrigin: string,
  conversationId: string | null | undefined,
): Promise<void> {
  const [u] = await db
    .select({ email: users.email, locale: users.locale, name: users.name })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!u?.email) throw new Error('agent has no email for escalation fallback');
  const locale = isLocale(u.locale) ? u.locale : defaultLocale;
  const result = await notifyEscalation({
    to: u.email,
    agentDisplayName: u.name ?? '',
    agentLocale: locale,
    buyerName: conversationId
      ? await loadBuyerName(eq(conversations.id, conversationId))
      : null,
    said: email?.said ?? null,
    note: email?.note ?? null,
    inboxHref: `${publicOrigin}/${locale}/app/inbox`,
  });
  if (!result.sent) throw new Error(`agent email not sent: ${result.skipped}`);
}

async function emailViewingNotice(
  viewingId: string,
  kind: ViewingNoticeKind,
  appUrl: string,
  undelivered?: string,
): Promise<void> {
  const facts = await loadViewingNotice(viewingId);
  // Deleted with the listing or the account: nobody is waiting for it.
  if (!facts) return;
  if (!facts.email) throw new Error('the agent of the visit has no email');
  const result = await notifyViewingNotice({
    ...facts,
    to: facts.email,
    kind,
    appUrl,
    undelivered,
  });
  if (!result.sent) throw new Error(`agent email not sent: ${result.skipped}`);
}

/** For a message that never left. The outcome of any other is already known. */
async function emailBuyerNotTold(
  n: ViewingNotification,
  appUrl: string,
): Promise<void> {
  const message = buyerMustKnow(n);
  if (!message?.conversationId) return;
  const [thread] = await db
    .select({ mode: conversations.mode, buyerJid: conversations.buyerJid })
    .from(conversations)
    .where(eq(conversations.id, message.conversationId))
    .limit(1);
  // The web chat shows it by itself, and who said STOP is not to be written to.
  if (
    !thread ||
    thread.mode === 'opted_out' ||
    !isDeliverablePeerJid(thread.buyerJid)
  ) {
    return;
  }
  await emailViewingNotice(n.viewingId, 'buyer_not_told', appUrl, message.text);
}

/** Meta may still refuse it later; the webhook finds it by this id and emails. */
async function recordBuyerNotToldNotice(
  n: ViewingNotification,
  providerMessageId: string,
): Promise<void> {
  const delivery = {
    state: 'accepted',
    providerMessageId,
    undelivered: buyerViewingMessage(n)?.text,
  };
  await db
    .update(jobOutbox)
    .set({
      payload: sql`jsonb_set(${jobOutbox.payload}, '{agentDelivery}', ${JSON.stringify(delivery)}::jsonb)`,
    })
    .where(
      and(
        eq(jobOutbox.topic, 'viewing-notification'),
        sql`${jobOutbox.payload}->'notification' = ${JSON.stringify(n)}::jsonb`,
      ),
    );
}

/** WhatsApp and Telegram are off: whatever the agent has to know is an email. */
async function emailViewingNotification(
  { notification: n, emailedSeparately }: ViewingNotificationHandoffData,
  appUrl: string,
): Promise<void> {
  const kind = agentNoticeKind(n);
  if (!kind) return emailBuyerNotTold(n, appUrl);
  if (!emailedSeparately) await emailViewingNotice(n.viewingId, kind, appUrl);
}

/** Exported for tests. */
export async function reportUnansweredResume(
  { command: { buyerJid, conversationId } }: ThreadResumePayload,
  emailAgent: (userId: string, text: string) => Promise<void>,
): Promise<void> {
  const [thread] = await db
    .select({
      userId: conversations.userId,
      mode: conversations.mode,
      locale: users.locale,
    })
    .from(conversations)
    .innerJoin(users, eq(users.id, conversations.userId))
    .where(eq(conversations.id, conversationId))
    .limit(1);
  if (thread?.mode !== 'auto') return;
  const { open } = await loadOpenThread(eq(conversations.id, conversationId));
  if (!open.some(isOpenQuestion)) return;
  const locale = isLocale(thread.locale) ? thread.locale : defaultLocale;
  await emailAgent(
    thread.userId,
    AGENT_NOTICES[locale].buyerFailed(jidToE164(buyerJid) ?? buyerJid),
  );
}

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
  const engines = new Map<string, Engine>();
  /** Builds the engine of an agent whose WhatsApp is not connected. */
  const engineStarters = new Map<string, () => Promise<Engine>>();
  /** Queue jobs that are sending something right now. */
  const deliveries = new Set<Promise<void>>();
  const trackDelivery = (work: Promise<void>): Promise<void> => {
    const done = work.finally(() => deliveries.delete(done));
    deliveries.add(done);
    return done;
  };
  // Runs right before the transports close: take nothing new, then answer what
  // buyers already sent. Whatever the timeout cuts short is in the transcript.
  registerCleanup(async () => {
    const drained = (async () => {
      await Promise.all([
        inboundSubscriber.stop(),
        telegramSubscriber.stop(),
        ...Array.from(sharedTelegramByToken.values()).map((tg) =>
          tg.stopInbound(),
        ),
      ]);
      // Again while a round leaves something with a teammate's engine.
      do {
        await Promise.all([
          ...Array.from(engines.values()).map((engine) => engine.drain()),
          Promise.allSettled(deliveries),
        ]);
      } while (Array.from(engines.values()).some((engine) => !engine.idle));
    })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        log.warn('messaging drain timed out; closing transports');
        resolve();
      }, DRAIN_TIMEOUT_MS);
    });
    await Promise.race([drained, timeout]).finally(() => clearTimeout(timer));
  });
  const agentsWithWaInbound = new Set<string>();
  const viewingSenders = new Map<string, ViewingSenders>();
  const waOutboundHandlers = new Map<
    string,
    (command: OutboundCommand) => Promise<void>
  >();
  const threadResumeHandlers = new Map<
    string,
    (data: ThreadResumePayload) => Promise<void>
  >();
  /** As stored right now: the agent can change it at any moment. */
  const pairingOf = (userId: string): Promise<WhatsappPairing> =>
    loadWhatsappPairing(userId, { server: config });
  /** The phone the agent is told things on; undefined when that is by email. */
  const noticeJidOf = async (userId: string): Promise<string | undefined> => {
    const { noticesTo, agentJid } = await pairingOf(userId);
    return noticesTo === 'whatsapp' ? agentJid! : undefined;
  };
  /** The Meta number each agent's transport sends from. */
  const metaNumbers = new Map<string, string>();
  /** Agents whose WhatsApp could not start yet. */
  const waRetries = new Map<string, () => Promise<void>>();
  const wiredAgents = new Map<string, Promise<void>>();

  const routing = createThreadRouting({
    transportOf: async (userId, peerJid) => {
      // A phone that was unlinked can leave its transport behind.
      const works =
        isTelegramPeerJid(peerJid) || (await pairingOf(userId)).usable;
      return works ? transportFor(liveTransports.get(userId), peerJid) : null;
    },
    personalJidOf: async (userId) =>
      (await pairingOf(userId)).agentJid ?? undefined,
  });
  const engineOf = async (userId: string): Promise<Engine | null> => {
    await wireOnDemand(userId);
    return (
      engines.get(userId) ??
      (await outsideThreadWorkspace(() => engineStarters.get(userId)?.())) ??
      null
    );
  };
  const hydrationNegativeCache = new Map<string, number>();

  const { primary: llm, escalation: escalationLlm } = await makeMessagingLlmAsync(log);

  let livePrimaryAgent = process.env.PRIMARY_AGENT ?? '';
  try {
    if (typeof getSettings === 'function') {
      const appSettings = await getSettings(['PRIMARY_AGENT']);
      if (appSettings.PRIMARY_AGENT?.trim()) {
        livePrimaryAgent = appSettings.PRIMARY_AGENT.trim();
      }
    }
  } catch {
    // Fall back to process.env.
  }
  const publicOrigin = await loadPublicOrigin();

  const inboundBacklog = new WaInboundBacklog(pubRedis);
  const backlogDrainer = new InboundBacklogDrainer({
    backlog: inboundBacklog,
    dispatch: async (userId, message) => {
      if (stopping) return false;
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

  const evolutionOf = (userId: string, ownJid: string): EvolutionTransport =>
    new EvolutionTransport({
      userId,
      ownJid,
      subscriber: inboundSubscriber,
      apiUrl: config.evolutionApiUrl!,
      apiKey: config.evolutionApiKey!,
      instanceName: `${config.evolutionInstancePrefix}_${userId.slice(0, 8)}`,
      webhookUrl: evolutionWebhookUrl({
        evolutionApiUrl: config.evolutionApiUrl!,
        internalWebUrl: process.env.WEB_INTERNAL_URL,
        publicOrigin,
      }),
      resolvePeerJid: (uid, provisional, wire) =>
        resolveCanonicalBuyerJid(uid, provisional, wire.businessScopedUserId),
      wrapDispatch: (fn) => runWithWorkspaceScopeMemo(fn),
    });

  /** Agents whose stored phone Evolution has not confirmed or denied yet. */
  const unsettled = new Set<string>();

  /**
   * What is stored about a phone can be wrong: v1.4.0 left rows that do not say
   * whether it was ever scanned, and it can be linked or unlinked while nobody
   * listens. Evolution knows. Until it answers, the row is believed.
   */
  async function settlePhone(userId: string): Promise<'linked' | null> {
    const stored = async () =>
      (
        await db
          .select()
          .from(whatsappSessions)
          .where(eq(whatsappSessions.userId, userId))
          .limit(1)
      )[0];
    const row = await stored();
    if (!row || row.lastDisconnectReason === 'manual_disconnect') {
      unsettled.delete(userId);
      return null;
    }
    unsettled.add(userId);
    const { usable, ownJid } = await pairingOf(userId);
    const evolution = evolutionOf(userId, ownJid ?? '');
    const linked = await evolution.isLinked({ ask: usable });
    if (linked === null) return null;
    const jid = linked
      ? ((await evolution.linkedJid().catch(() => null)) ?? row.workJid)
      : null;
    if (linked && !jid) return null;
    // The agent pressed something, or the webhook was called, in the meantime.
    if ((await stored())?.updatedAt.getTime() !== row.updatedAt.getTime()) {
      return null;
    }
    unsettled.delete(userId);
    if (!jid) {
      if (usable) await markWaDisconnected(userId, 'logged_out');
      return null;
    }
    const known =
      usable &&
      row.connectionType === 'evolution' &&
      !row.displayPhoneNumber &&
      ownJid === jid.replace(/:\d+@/, '@');
    if (!known) await markWaConnected(userId, jid, 'evolution');
    return 'linked';
  }

  async function createWaTransportForAgent(
    agentUserId: string,
    agentId: string,
    pairing: WhatsappPairing,
  ): Promise<MessagingTransport | null> {
    if (config.waTransport === 'meta-cloud') {
      const { metaPhoneNumberId: phoneNumberId } = pairing;
      const ownJid = pairing.ownJid ?? `${phoneNumberId}@s.whatsapp.net`;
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
      metaNumbers.set(agentUserId, phoneNumberId);
      return transport;
    }

    if (config.waTransport === 'evolution') {
      if (!config.evolutionApiUrl || !config.evolutionApiKey) {
        throw new Error(`Evolution API credentials incomplete for ${agentUserId}`);
      }
      const transport = evolutionOf(
        agentUserId,
        pairing.ownJid ?? `${agentId}@s.whatsapp.net`,
      );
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
    pairing: WhatsappPairing,
    withWhatsapp: boolean,
  ): Promise<MessagingTransport> {
    let waTransport: MessagingTransport | null = null;
    if (withWhatsapp) {
      try {
        waTransport = await createWaTransportForAgent(agentUserId, agentId, pairing);
      } catch (err) {
        // If Telegram is also enabled, let Telegram run even if this agent's
        // WhatsApp session isn't paired yet.
        if (!config.telegramEnabled) throw err;
        log.warn(
          { err: toLogSafeError(err), agentUserId },
          'WhatsApp is not up for agent; continuing with Telegram and retrying',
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

    if (sharedTelegram && config.waTransport !== 'disabled') {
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
  type AgentRow = Pick<
    (typeof agents)[number],
    | 'id'
    | 'userId'
    | 'slug'
    | 'displayName'
    | 'aiName'
    | 'languages'
    | 'timezone'
    | 'personalWhatsappE164'
    | 'isDemo'
  >;

  async function loadAgent(userId: string): Promise<AgentRow | undefined> {
    const [row] = await db
      .select({ ...getTableColumns(agentProfile), isDemo: users.isDemo })
      .from(agentProfile)
      .innerJoin(users, eq(agentProfile.userId, users.id))
      .where(eq(agentProfile.userId, userId))
      .limit(1);
    return row;
  }

  const failedAgents = new Map<string, AgentRow>();

  /**
   * An agent who joined after the start, or who has no number of their own, can
   * be given a thread all the same, even before completing their profile.
   */
  const wireOnDemand = (userId: string): Promise<void> =>
    wiredAgents.get(userId) ??
    outsideThreadWorkspace(() => wireAnyAgent(userId));

  async function wireAnyAgent(userId: string): Promise<void> {
    const agent = (await loadAgent(userId)) ?? (await bareAgent(userId));
    if (!agent) return;
    await wireAgent(agent, true).catch((err) => {
      // Their own number is down. A teammate's can still write to the buyer.
      failedAgents.set(userId, agent);
      log.warn({ err: toLogSafeError(err), userId }, 'agent wired without WhatsApp');
    });
  }

  async function bareAgent(userId: string): Promise<AgentRow | undefined> {
    const [user] = await db
      .select({ name: users.name, locale: users.locale, isDemo: users.isDemo })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    return (
      user && {
        id: userId,
        userId,
        slug: userId,
        displayName: user.name ?? '',
        aiName: null,
        languages: user.locale ? [user.locale] : [],
        timezone: null,
        personalWhatsappE164: null,
        isDemo: user.isDemo,
      }
    );
  }

  // Same fallback as the web webhook: a slug that matches nobody (typo, renamed
  // profile) must not leave the bot polling with no agent behind it.
  if (livePrimaryAgent && !agents.some((a) => a.slug === livePrimaryAgent)) {
    log.warn({ primaryAgent: livePrimaryAgent }, 'PRIMARY_AGENT matches no agent; using the oldest');
    livePrimaryAgent = '';
  }

  function wireAgent(agent: AgentRow, onDemand = false): Promise<void> {
    const wired = wiredAgents.get(agent.userId);
    if (wired) return wired;
    const wiring = setUpAgent(agent, onDemand).then(
      (done) => {
        if (!done) wiredAgents.delete(agent.userId);
      },
      (err: unknown) => {
        wiredAgents.delete(agent.userId);
        throw err;
      },
    );
    wiredAgents.set(agent.userId, wiring);
    return wiring;
  }

  /** False when the agent may not use WhatsApp in the workspace they have open. */
  async function setUpAgent(agent: AgentRow, onDemand: boolean): Promise<boolean> {
    const mayStart = await resolveSelectedWaServiceAccess(agent.userId);
    if (!mayStart && !onDemand) return false;
    // Shared by every attempt to set this agent up: the engine and the listeners
    // of one that failed halfway stay, and must see what a later one connects.
    const live = () => liveTransports.get(agent.userId) ?? null;
    const engineTransport = () =>
      createThreadTransport(
        live,
        (peerJid) => routing.forPeer(agent.userId, peerJid),
      );

    /**
     * Everything the agent can change in the browser, as saved right now. The
     * engine asks again whenever it has something to do.
     */
    const loadIdentity = async (): Promise<AgentIdentity> => {
      const pairing = await pairingOf(agent.userId);
      const saved =
        (await loadAgent(agent.userId)) ??
        (await bareAgent(agent.userId)) ??
        agent;
      const [user] = await db
        .select({ email: users.email })
        .from(users)
        .where(eq(users.id, agent.userId))
        .limit(1);
      const ownJid =
        pairing.ownJid ?? live()?.getOwnJid() ?? `${agent.id}@s.whatsapp.net`;
      return {
        agentWorkOwnJid: ownJid,
        // Whoever writes from it is the agent, also while WhatsApp is down.
        agentPersonalJid: pairing.agentJid ?? ownJid,
        sameNumberMode: pairing.noticesTo === 'email',
        agentLocale: pickAgentLocale(saved.languages),
        agentTimezone: saved.timezone ?? null,
        agentName: saved.displayName,
        aiName: saved.aiName ?? null,
        agentEmail: user?.email ?? undefined,
      };
    };

    const watchConnection = (transport: MessagingTransport): void => {
      const wa = transport instanceof CompositeMessagingTransport ? transport.wa : null;
      transport.onConnectionUpdate((up) => {
        if (up.state !== 'closed') return;
        agentsWithWaInbound.delete(agent.userId);
        if (transport instanceof CompositeMessagingTransport) {
          // Only WhatsApp went away; Telegram buyers still get answers.
          if (transport.wa === wa) transport.wa = null;
          return;
        }
        if (live() !== transport) return;
        liveTransports.delete(agent.userId);
        backlogDrainer.unregister(agent.userId);
        viewingBacklogDrainer.unregister(agent.userId);
      });
    };

    let connectingWhatsapp: Promise<void> | null = null;
    /** Bring up WhatsApp on a transport that is running on Telegram alone. */
    const connectWhatsapp = (link = false): Promise<void> => {
      connectingWhatsapp ??= (async () => {
        const transport = live();
        if (!(transport instanceof CompositeMessagingTransport) || transport.wa) return;
        const pairing = await pairingOf(agent.userId);
        if (!link && !pairing.usable) {
          waRetries.delete(agent.userId);
          return;
        }
        const wa = await createWaTransportForAgent(agent.userId, agent.id, pairing);
        if (!wa) return;
        if (stopping) {
          await closeTransportCleanly(wa);
          throw new Error('messaging is stopping');
        }
        agentsWithWaInbound.add(agent.userId);
        waRetries.delete(agent.userId);
        transport.attachWhatsapp(wa);
        watchConnection(transport);
        void backlogDrainer.drainNow(agent.userId);
        void viewingBacklogDrainer.drainNow(agent.userId);
      })().finally(() => {
        connectingWhatsapp = null;
      });
      return connectingWhatsapp;
    };

    const startEngine = (identity: AgentIdentity): Engine => {
      const started = buildAgentEngine({
        userId: agent.userId,
        ...identity,
        loadIdentity,
        transport: engineTransport(),
        engineOf,
        llm,
        escalationLlm,
        contextLabelForBuyer: createDrizzleContextLabel(agent.userId),
        leadPrefsForBuyer: createDrizzleLeadPrefs(agent.userId),
        appUrl: publicOrigin,
        inboxBaseUrl: publicOrigin,
        escalationTemplate: resolveEscalationTemplate(),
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
      started.attach();
      engines.set(agent.userId, started);
      return started;
    };
    engineStarters.set(agent.userId, async () => {
      const identity = await loadIdentity();
      // It may have connected meanwhile.
      return engines.get(agent.userId) ?? startEngine(identity);
    });

    let replacing = false;
    /** The agent connected another Meta number than the one that is running. */
    const dropFormerNumber = async (): Promise<void> => {
      const { metaPhoneNumberId } = await pairingOf(agent.userId);
      const running = live();
      const former =
        running instanceof CompositeMessagingTransport ? running.wa : running;
      if (!former || metaNumbers.get(agent.userId) === metaPhoneNumberId) return;
      replacing = true;
      try {
        await closeTransportCleanly(former);
      } finally {
        replacing = false;
      }
    };

    /** `link`: the agent pressed Connect, so also without a linked phone. */
    const startSession = async (link = false): Promise<MessagingTransport> => {
      if (link && config.waTransport === 'meta-cloud') await dropFormerNumber();
      const running = live();
      if (running) {
        await connectWhatsapp(link);
        return running;
      }
      const pairing = await pairingOf(agent.userId);
      const withWhatsapp =
        config.waTransport !== 'disabled' && (link || pairing.usable);
      const transport = await createTransportForAgent(
        agent.userId,
        agent.id,
        agent.slug,
        pairing,
        withWhatsapp,
      );
      const identity = await loadIdentity();

      liveTransports.set(agent.userId, transport);
      watchConnection(transport);
      if (
        withWhatsapp &&
        transport instanceof CompositeMessagingTransport &&
        !transport.wa
      ) {
        waRetries.set(agent.userId, () => connectWhatsapp());
      }

      const engine = engines.get(agent.userId);
      if (engine) engine.rebind(engineTransport());
      else startEngine(identity);

      void backlogDrainer.register(agent.userId);
      void viewingBacklogDrainer.register(agent.userId);
      return transport;
    };

    const canEagerStart =
      mayStart &&
      (config.telegramEnabled || (await pairingOf(agent.userId)).usable);

    const outboundRecorder = new DrizzleMessageRecorder(agent.userId);
    waOutboundHandlers.set(
      agent.userId,
      createDurableWaOutboundHandler({
        userId: agent.userId,
        messages: outboundRecorder,
        getTransport: ({ conversationId, buyerJid }) =>
          routing.forConversation(conversationId, buyerJid),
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

    threadResumeHandlers.set(
      agent.userId,
      createThreadResumeHandler({
        getEngine: () => engineOf(agent.userId),
        getTransport: ({ conversationId, buyerJid }) =>
          routing.forConversation(conversationId, buyerJid),
        messages: outboundRecorder,
        hasServiceAccess: resolveWaServiceAccess,
      }),
    );

    /** To their number of today: a notice can carry the one of last week. */
    const sendToAgent = async (text: string): Promise<string | null> => {
      const jid = await noticeJidOf(agent.userId);
      if (!jid) {
        throw new NotSentError('the agent is told by email', {
          code: 'transport_unavailable',
        });
      }
      return sendAgentTextWithLiveTransport(
        () => transportFor(live(), jid),
        jid,
        text,
      );
    };
    viewingSenders.set(
      agent.userId,
      createViewingSenders({
        assignedUserId: agent.userId,
        sendToJid: (_jid, text) => sendToAgent(text),
        emailAgent: (viewingId, kind) =>
          emailViewingNotice(viewingId, kind, publicOrigin),
        reportBuyerNotTold: async (n) => {
          const text = buyerNotToldMessage(n);
          if (!text) return;
          let sentId: string | null;
          try {
            sentId = await sendToAgent(text);
          } catch {
            await emailBuyerNotTold(n, publicOrigin);
            return;
          }
          if (sentId) await recordBuyerNotToldNotice(n, sentId).catch(() => {});
        },
        sendBuyerText: async (buyerJid, text, conversationId) => {
          const channelOn = isTelegramPeerJid(buyerJid)
            ? config.telegramEnabled
            : config.waTransport !== 'disabled';
          if (!channelOn) {
            throw new SendRejectedError('the channel of this buyer is off');
          }
          const t = await routing.forConversation(conversationId, buyerJid);
          if (!t || !t.getOwnJid()) {
            throw new NotSentError('viewing buyer transport unavailable');
          }
          if (t.sendTextTracked) {
            return await t.sendTextTracked(buyerJid, text);
          }
          await t.sendText(buyerJid, text);
          return { providerMessageId: null };
        },
      }),
    );

    // Last: without their own number they still work in a teammate's thread.
    if (canEagerStart) {
      await startSession();
    }

    await attachWaControlBridge({
      userId: agent.userId,
      subscriber,
      publisher,
      startSession: () => startSession(true),
      onConnected: async (ownJid) => {
        // The row of a Meta number is complete when the agent connects it. That
        // of a phone too, if the webhook was called.
        if (config.waTransport !== 'evolution') return;
        const linked = await extractEvolutionTransport(live())
          ?.linkedJid()
          .catch(() => null);
        const { ownJid: known } = await pairingOf(agent.userId);
        await markWaConnected(
          agent.userId,
          linked ?? known ?? ownJid,
          'evolution',
        );
      },
      onStartFailed: async (reason) => {
        // A linked phone stays linked while its provider is unreachable.
        if (!(await pairingOf(agent.userId)).usable) {
          await markWaDisconnected(agent.userId, reason);
        } else if (!live()) {
          waRetries.set(agent.userId, async () => {
            if ((await pairingOf(agent.userId)).usable) await startSession();
            waRetries.delete(agent.userId);
          });
        }
      },
      onUnlinked: async () => {
        if ((await pairingOf(agent.userId)).usable) {
          await markWaDisconnected(agent.userId, 'logged_out');
        }
      },
      onDisconnected: async (reason) => {
        // Shutdown and settings reloads close transports too; the phone is
        // still paired, so do not report it as disconnected.
        if (stopping || replacing) return;
        await markWaDisconnected(agent.userId, reason);
      },
      getLiveTransport: live,
      onTransportCleared: () => {
        // Explicit user-initiated disconnect via POST /api/whatsapp/disconnect:
        // log out the Evolution API session cleanly.
        const evo = extractEvolutionTransport(live());
        waRetries.delete(agent.userId);
        if (!(live() instanceof CompositeMessagingTransport)) {
          liveTransports.delete(agent.userId);
          backlogDrainer.unregister(agent.userId);
          viewingBacklogDrainer.unregister(agent.userId);
        }
        if (evo) {
          void evo.logout().catch((err) => {
            log.warn(
              { err: toLogSafeError(err), userId: agent.userId },
              'evolution explicit logout failed',
            );
          });
        }
      },
      logger: log,
    });
    return true;
  }

  // Prioritize PRIMARY_AGENT first so it claims shared Telegram inbound when configured.
  const orderedAgents = livePrimaryAgent
    ? [...agents].sort((a, b) =>
        a.slug === livePrimaryAgent ? -1 : b.slug === livePrimaryAgent ? 1 : 0,
      )
    : agents;

  const asksEvolution =
    config.waTransport === 'evolution' &&
    Boolean(config.evolutionApiUrl && config.evolutionApiKey);
  if (asksEvolution) {
    await Promise.all(
      agents.map(({ userId }) =>
        settlePhone(userId).catch((err) =>
          log.warn({ err: toLogSafeError(err), userId }, 'Evolution did not say whether a phone is linked; asking again later'),
        ),
      ),
    );
  }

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
    if (retryingAgents || failedAgents.size + waRetries.size + unsettled.size === 0) return;
    retryingAgents = true;
    try {
      const starting = (userId: string) =>
        agentsWithWaInbound.has(userId) ||
        failedAgents.has(userId) ||
        waRetries.has(userId);
      await Promise.all(
        [...unsettled].map(async (userId) => {
          try {
            // As if the webhook had said so.
            if ((await settlePhone(userId)) && !starting(userId)) {
              await publisher.publishCommand(userId, { kind: 'connect' });
            }
          } catch (err) {
            log.debug({ err: toLogSafeError(err), userId }, 'Evolution still does not answer');
          }
        }),
      );
      if (stopping) return;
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
      for (const [userId, connectWhatsapp] of waRetries) {
        if (stopping) return;
        try {
          await connectWhatsapp();
          log.info({ userId }, 'WhatsApp is up after retry');
        } catch (err) {
          log.debug({ err: toLogSafeError(err), userId }, 'WhatsApp retry failed');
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

  const canReachAgent = (userId: string, jid: string): boolean =>
    !!transportFor(liveTransports.get(userId), jid);

  /** WhatsApp or nothing: not worth an escalation template or an extra email. */
  const deliverDigest = (msg: AgentMessage) =>
    routeAgentMessage(msg, {
      getSenders: (id) => viewingSenders.get(id),
      getPersonalJid: noticeJidOf,
      hasLiveTransport: canReachAgent,
    });

  const escalationTpl = resolveEscalationTemplate();
  /** WhatsApp, else the approved template, else email. Throws when none worked. */
  const deliverAlert = (alert: AgentAlert): Promise<void> => trackDelivery((async () => {
    const { userId, summary: text } = alert;
    await wireOnDemand(userId);
    if (alert.digest) {
      if ((await deliverDigest({ userId, text })) === 'dropped') {
        throw new Error('digest: WhatsApp is not connected');
      }
      return;
    }
    await routeAgentMessage(
      { userId, text },
      {
        onSent: (id) => recordAlertDelivered(alert, id),
        getSenders: (id) => viewingSenders.get(id),
        getPersonalJid: noticeJidOf,
        hasLiveTransport: canReachAgent,
        sendTemplate: escalationTpl
          ? async (jid, body) => {
              const t = liveTransports.get(userId);
              if (!t?.sendTemplate) throw new Error('transport has no template send');
              const receipt = await t.sendTemplate(jid, {
                name: escalationTpl.name,
                language: escalationTpl.language,
                bodyParameters: [flattenTemplateBodyParam(body)],
              });
              return receipt?.providerMessageId ?? null;
            }
          : undefined,
        fallbackEmail: (uid) =>
          emailAgentEscalation(
            uid,
            alert.email,
            publicOrigin,
            alert.conversationId,
          ),
      },
    );
  })());

  const agentMsgPattern = agentMessagePattern();
  const cmdPattern = commandsPattern();
  await patternSubRedis.psubscribe(agentMsgPattern, cmdPattern);
  patternSubRedis.on('pmessage', async (pattern, channel, payload) => {
    if (pattern === agentMsgPattern) {
      try {
        const msg = JSON.parse(payload);
        if (!isAgentMessage(msg)) return;
        const alert: AgentAlert = {
          userId: msg.userId,
          summary: msg.text,
          conversationId: msg.conversationId,
        };
        // About a waiting buyer, so it must arrive. Digests share this channel.
        if (alert.conversationId) {
          await deliverAlert(alert).catch(async (err) => {
            log.warn({ err: toLogSafeError(err) }, 'agent alert failed; queued for retry');
            await deps.enqueueDeferredEscalation(alert, Date.now());
          });
          return;
        }
        if ((await deliverDigest(msg)) === 'dropped') {
          await deps
            .enqueueDeferredEscalation({ ...alert, digest: true }, Date.now())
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
        const row = await loadAgent(userId);
        if (!row) {
          hydrationNegativeCache.set(userId, Date.now() + 60_000);
          return;
        }
        await wireAgent(row);
        // The agent listens from now on, and this was meant for them.
        await pubRedis.publish(channel, payload);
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

  return {
    config,
    deliverWaOutbound: async (data) => {
      await wireOnDemand(data.userId);
      const handler = waOutboundHandlers.get(data.userId);
      if (!handler) throw new Error(`messaging agent ${data.userId} is not wired`);
      await trackDelivery(handler(data.command));
    },
    deliverThreadResume: async (data) => {
      const [thread] = await db
        .select({ userId: conversations.userId })
        .from(conversations)
        .where(eq(conversations.id, data.command.conversationId))
        .limit(1);
      if (!thread) return;
      await wireOnDemand(thread.userId);
      const handler = threadResumeHandlers.get(thread.userId);
      if (!handler) throw new Error(`messaging agent ${thread.userId} is not wired`);
      await trackDelivery(handler(data));
    },
    deliverViewingNotification: ({ notification, emailedSeparately }) => trackDelivery((async () => {
      if (alreadyEmailed({ notification, emailedSeparately }, config)) return;
      await wireOnDemand(notification.userId);
      const senders = viewingSenders.get(notification.userId);
      if (!senders) {
        throw new Error(`viewing agent ${notification.userId} is not wired`);
      }
      // Not held back while the agent's WhatsApp is down: buyers are answered
      // from the number of their own thread, and `sendAgent` emails instead.
      await deliverWithViewingAuthority(notification, () =>
        handleViewingNotification(notification, senders),
      );
    })()),
    deliverDeferredEscalation: deliverAlert,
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
  /** Off in Settings, as opposed to restarting or failing to boot. */
  let disabledByConfig = false;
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
      disabledByConfig = !nextConfig.externalMessagingEnabled;
      if (disabledByConfig) {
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
    deliverThreadResume: async (data) => {
      if (!active) throw new Error('messaging module is not running');
      await active.deliverThreadResume(data);
    },
    giveUpThreadResume: async (data) =>
      reportUnansweredResume(data, async (userId, text) =>
        emailAgentEscalation(
          userId,
          { said: null, note: text },
          await loadPublicOrigin(),
          data.command.conversationId,
        ),
      ),
    deliverViewingNotification: async (data) => {
      if (!active) {
        if (disabledByConfig) {
          return emailViewingNotification(data, await loadPublicOrigin());
        }
        // Restarting: fail the job so the queue retries it.
        throw new Error('messaging module is not running yet');
      }
      await active.deliverViewingNotification(data);
    },
    giveUpViewingNotification: async (data) =>
      emailBuyerNotTold(data.notification, await loadPublicOrigin()),
    deliverDeferredEscalation: (queued) =>
      deliverIfStillOpen(queued, async (alert) => {
        if (active) return active.deliverDeferredEscalation(alert);
        if (!disabledByConfig) {
          throw new Error('messaging module is not running yet');
        }
        if (alert.digest) return;
        await emailAgentEscalation(
          alert.userId,
          alert.email,
          await loadPublicOrigin(),
          alert.conversationId,
        );
      }),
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
        // Off before the drain: a job picked up meanwhile must be retried, not
        // sent through a transport that is about to close.
        const last = active;
        active = null;
        await last.stop();
      }
    },
  };
}

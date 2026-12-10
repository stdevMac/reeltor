import type { MessagingTransportKind } from './types';

export interface MessagingRuntimeConfig {
  waTransport: Exclude<MessagingTransportKind, 'telegram'>;
  telegramEnabled: boolean;
  telegramMode: 'polling' | 'webhook';
  telegramBotToken: string | null;
  telegramWebhookSecret: string | null;
  telegramWebhookUrl: string | null;
  telegramEscalationChatId: string | null;
  metaAccessToken: string | null;
  metaPhoneNumberId: string | null;
  metaAppSecret: string | null;
  metaVerifyToken: string | null;
  metaDisplayPhoneNumber: string | null;
  evolutionApiUrl: string | null;
  evolutionApiKey: string | null;
  evolutionInstancePrefix: string;
  /** True whenever any external messaging channel (WhatsApp or Telegram) is enabled. */
  externalMessagingEnabled: boolean;
}

const VALID_WA_TRANSPORTS = new Set<MessagingRuntimeConfig['waTransport']>([
  'disabled',
  'meta-cloud',
  'evolution',
  'fake',
]);

function trimOrNull(val: string | undefined): string | null {
  if (!val) return null;
  const t = val.trim();
  return t.length > 0 ? t : null;
}

export function resolveWaTransportKind(
  raw: string | undefined,
): MessagingRuntimeConfig['waTransport'] {
  const normalized = raw?.trim().toLowerCase();
  if (
    normalized &&
    VALID_WA_TRANSPORTS.has(normalized as MessagingRuntimeConfig['waTransport'])
  ) {
    return normalized as MessagingRuntimeConfig['waTransport'];
  }
  return 'disabled';
}

export function resolveMessagingConfig(
  env: Record<string, string | undefined> = process.env,
): MessagingRuntimeConfig {
  const waTransport = resolveWaTransportKind(env.WA_TRANSPORT);
  const telegramBotToken = trimOrNull(env.TELEGRAM_BOT_TOKEN);
  const telegramEnabled = telegramBotToken !== null;
  const telegramWebhookUrl = trimOrNull(env.TELEGRAM_WEBHOOK_URL);
  const rawTelegramMode = trimOrNull(env.TELEGRAM_MODE)?.toLowerCase();
  const telegramMode: 'polling' | 'webhook' =
    rawTelegramMode === 'webhook'
      ? 'webhook'
      : rawTelegramMode === 'polling'
        ? 'polling'
        : telegramWebhookUrl
          ? 'webhook'
          : 'polling';

  return {
    waTransport,
    telegramEnabled,
    telegramMode,
    telegramBotToken,
    telegramWebhookSecret: trimOrNull(env.TELEGRAM_WEBHOOK_SECRET),
    telegramWebhookUrl,
    telegramEscalationChatId: trimOrNull(env.TELEGRAM_ESCALATION_CHAT_ID),
    metaAccessToken: trimOrNull(env.WA_META_ACCESS_TOKEN),
    metaPhoneNumberId: trimOrNull(env.WA_META_PHONE_NUMBER_ID),
    metaAppSecret: trimOrNull(env.WA_META_APP_SECRET),
    metaVerifyToken: trimOrNull(env.WA_META_VERIFY_TOKEN),
    metaDisplayPhoneNumber: trimOrNull(env.WA_META_DISPLAY_PHONE_NUMBER),
    evolutionApiUrl: trimOrNull(env.EVOLUTION_API_URL),
    evolutionApiKey: trimOrNull(env.EVOLUTION_API_KEY),
    evolutionInstancePrefix:
      trimOrNull(env.EVOLUTION_INSTANCE_NAME) ??
      trimOrNull(env.EVOLUTION_INSTANCE_PREFIX) ??
      'reeltor',
    externalMessagingEnabled: telegramEnabled || waTransport !== 'disabled',
  };
}

export function isExternalMessagingEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return resolveMessagingConfig(env).externalMessagingEnabled;
}

export const SETTINGS_INVALIDATED_CHANNEL = 'reeltor:settings:invalidated';

import IORedis from 'ioredis';
import {
  applyLiveAppUrl,
  getSetting,
  getSettings,
  needsInitialSetup,
  publishSettingsInvalidation,
  registerSettingsInvalidationPublisher,
  subscribeSettingsInvalidation,
} from '@reeltor/db';

export type RegistrationMode = 'invite' | 'open' | 'closed';
export type CaptchaProvider = 'none' | 'altcha' | 'turnstile';
export type VideoEngine = 'slideshow' | 'openrouter' | 'fal' | 'google_veo';
export type TtsProvider = 'none' | 'openai' | 'elevenlabs';
export type WhatsAppTransport = 'disabled' | 'meta-cloud' | 'evolution';

export interface InstanceConfig {
  productName: string;
  companyName: string | null;
  legalEntity: string | null;
  logoUrl: string | null;
  brandColor: string | null;
  supportEmail: string | null;
  securityEmail: string | null;
  legalTermsUrl: string | null;
  legalPrivacyUrl: string | null;
  primaryAgent: string | null;
  appUrl: string;
  registrationMode: RegistrationMode;
  needsSetup: boolean;
  authProviders: {
    credentials: true;
    google: boolean;
    email: boolean;
  };
  captcha: {
    provider: CaptchaProvider;
    siteKey?: string;
  };
  capabilities: {
    ai: boolean;
    videoEngine: VideoEngine;
    tts: TtsProvider;
    messaging: {
      web: true;
      telegram: boolean;
      whatsapp: WhatsAppTransport;
    };
  };
}

let _pubClient: IORedis | null = null;
let _subClient: IORedis | null = null;
let _pubsubInitialized = false;

function getRedisUrl(): string | null {
  const url = process.env.REDIS_URL?.trim();
  return url ? url : null;
}

function makeFailFastRedis(url: string): IORedis {
  const client = new IORedis(url, {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: 1000,
    commandTimeout: 1000,
    retryStrategy: (times) => Math.min(times * 500, 10_000),
  });
  client.on('error', () => {
    // Non-fatal: settings fall back to TTL refresh if Redis is temporarily down.
  });
  return client;
}

/**
 * Lazily wire Redis pub/sub invalidation for `instance_settings` so web UI
 * updates propagate immediately to other web replicas and `worker`.
 */
export function ensureSettingsPubSubWired(): void {
  if (_pubsubInitialized) return;
  if (process.env.NODE_ENV === 'test' || process.env.NEXT_PHASE === 'phase-production-build') {
    return;
  }
  const url = getRedisUrl();
  if (!url) return;

  _pubsubInitialized = true;
  try {
    _pubClient = makeFailFastRedis(url);
    registerSettingsInvalidationPublisher(_pubClient);

    _subClient = new IORedis(url, {
      maxRetriesPerRequest: null,
      retryStrategy: (times) => Math.min(times * 500, 15_000),
    });
    _subClient.on('error', () => {});
    void subscribeSettingsInvalidation(_subClient, () => void applyLiveAppUrl()).catch(() => {});
  } catch {
    // Best-effort only.
  }
}

export async function publishSettingsChange(keys?: string[]): Promise<void> {
  ensureSettingsPubSubWired();
  await publishSettingsInvalidation(_pubClient, keys);
}

export function parseRegistrationMode(raw: string | undefined): RegistrationMode {
  const v = raw?.trim().toLowerCase();
  if (v === 'open' || v === 'closed' || v === 'invite') return v;
  return 'invite';
}

export async function getRegistrationMode(): Promise<RegistrationMode> {
  const raw = await getSetting('REGISTRATION_MODE');
  return parseRegistrationMode(raw);
}

function parseCaptchaProvider(raw: string | undefined): CaptchaProvider {
  const v = raw?.trim().toLowerCase();
  if (v === 'altcha' || v === 'turnstile' || v === 'none') return v;
  return 'none';
}

function parseVideoEngine(raw: string | undefined): VideoEngine {
  const v = raw?.trim().toLowerCase();
  if (v === 'openrouter' || v === 'fal' || v === 'google_veo' || v === 'slideshow') {
    return v;
  }
  return 'slideshow';
}

function parseTtsProvider(raw: string | undefined): TtsProvider {
  const v = raw?.trim().toLowerCase();
  if (v === 'openai' || v === 'elevenlabs' || v === 'none') return v;
  return 'none';
}

function parseWhatsAppTransport(raw: string | undefined): WhatsAppTransport {
  const v = raw?.trim().toLowerCase();
  if (v === 'meta-cloud' || v === 'evolution' || v === 'disabled') return v;
  return 'disabled';
}

function nonEmpty(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function isRealValue(value: string | undefined): boolean {
  const trimmed = value?.trim();
  return Boolean(trimmed && trimmed !== 'placeholder');
}

const INSTANCE_KEYS = [
  'PRODUCT_NAME',
  'COMPANY_NAME',
  'LEGAL_ENTITY',
  'LOGO_URL',
  'BRAND_COLOR',
  'SUPPORT_EMAIL',
  'SECURITY_EMAIL',
  'LEGAL_TERMS_URL',
  'LEGAL_PRIVACY_URL',
  'PRIMARY_AGENT',
  'APP_URL',
  'REGISTRATION_MODE',
  'AUTH_GOOGLE_ID',
  'AUTH_GOOGLE_SECRET',
  'EMAIL_PROVIDER',
  'RESEND_API_KEY',
  'SMTP_HOST',
  'CAPTCHA_PROVIDER',
  'TURNSTILE_SITE_KEY',
  'LLM_BASE_URL',
  'LLM_API_KEY',
  'VIDEO_ENGINE',
  'TTS_PROVIDER',
  'TELEGRAM_BOT_TOKEN',
  'WA_TRANSPORT',
] as const;

export async function getInstanceConfig(): Promise<InstanceConfig> {
  ensureSettingsPubSubWired();

  const [s, setupNeeded] = await Promise.all([
    getSettings(INSTANCE_KEYS),
    needsInitialSetup().catch(() => false),
  ]);

  const googleConfigured =
    isRealValue(s.AUTH_GOOGLE_ID) && isRealValue(s.AUTH_GOOGLE_SECRET);
  const emailProvider = (s.EMAIL_PROVIDER ?? 'log').trim().toLowerCase();
  const emailConfigured =
    (emailProvider === 'resend' && isRealValue(s.RESEND_API_KEY)) ||
    (emailProvider === 'smtp' && isRealValue(s.SMTP_HOST)) ||
    (emailProvider === 'log' && isRealValue(s.RESEND_API_KEY));

  const captchaProvider = parseCaptchaProvider(s.CAPTCHA_PROVIDER);
  const turnstileSiteKey = nonEmpty(s.TURNSTILE_SITE_KEY);
  const captcha: InstanceConfig['captcha'] =
    captchaProvider === 'turnstile' && turnstileSiteKey
      ? { provider: 'turnstile', siteKey: turnstileSiteKey }
      : { provider: captchaProvider };

  const aiEnabled = isRealValue(s.LLM_API_KEY) || isRealValue(s.LLM_BASE_URL);

  return {
    productName: nonEmpty(s.PRODUCT_NAME) ?? 'Realtor',
    companyName: nonEmpty(s.COMPANY_NAME),
    legalEntity: nonEmpty(s.LEGAL_ENTITY),
    logoUrl: nonEmpty(s.LOGO_URL),
    brandColor: nonEmpty(s.BRAND_COLOR),
    supportEmail: nonEmpty(s.SUPPORT_EMAIL),
    securityEmail: nonEmpty(s.SECURITY_EMAIL),
    legalTermsUrl: nonEmpty(s.LEGAL_TERMS_URL),
    legalPrivacyUrl: nonEmpty(s.LEGAL_PRIVACY_URL),
    primaryAgent: nonEmpty(s.PRIMARY_AGENT),
    appUrl: nonEmpty(s.APP_URL) ?? 'http://localhost:3000',
    registrationMode: parseRegistrationMode(s.REGISTRATION_MODE),
    needsSetup: setupNeeded,
    authProviders: {
      credentials: true,
      google: googleConfigured,
      email: emailConfigured,
    },
    captcha,
    capabilities: {
      ai: aiEnabled,
      videoEngine: parseVideoEngine(s.VIDEO_ENGINE),
      tts: parseTtsProvider(s.TTS_PROVIDER),
      messaging: {
        web: true,
        telegram: isRealValue(s.TELEGRAM_BOT_TOKEN),
        whatsapp: parseWhatsAppTransport(s.WA_TRANSPORT),
      },
    },
  };
}

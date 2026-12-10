'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  ArrowCounterClockwise,
  ArrowSquareOut,
  CheckCircle,
  FloppyDisk,
  LockSimple,
  PlugsConnected,
  WarningCircle,
  X,
} from '@phosphor-icons/react';

type SettingSource = 'db' | 'env' | 'default' | 'unset';

interface AdminSettingItem {
  key: string;
  group: string;
  isSecret: boolean;
  value: string | null;
  source: SettingSource;
  updatedAt: string | null;
}

type BadgeKind = 'connected' | 'local' | 'optional';

interface FieldSpec {
  key: string;
  labelKey: string;
  type?: 'text' | 'password' | 'select' | 'color';
  placeholder?: string;
  placeholderKey?: string;
  options?: Array<{ value: string; labelKey: string }>;
  hintKey?: string;
}

interface CardSpec {
  id: string;
  titleKey: string;
  descriptionKey: string;
  testGroup?: string;
  refreshOnSave?: boolean;
  keyLink?: { labelKey: string; href: string };
  fields: FieldSpec[];
  computeBadge: (
    effectiveVal: (key: string) => string,
  ) => BadgeKind;
}

const LLM_QUICK_PRESETS = [
  {
    id: 'ollama',
    labelKey: 'integrations.presets.ollama',
    badgeKey: 'integrations.presets.localBadge',
    baseUrl: 'http://ollama:11434/v1',
    model: 'llama3.2',
  },
  {
    id: 'gemini',
    labelKey: 'integrations.presets.gemini',
    badgeKey: 'integrations.presets.freeTierBadge',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.0-flash',
    keyUrl: 'https://aistudio.google.com/apikey',
  },
  {
    id: 'groq',
    labelKey: 'integrations.presets.groq',
    badgeKey: 'integrations.presets.freeTierBadge',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile',
    keyUrl: 'https://console.groq.com/keys',
  },
  {
    id: 'openrouter',
    labelKey: 'integrations.presets.openrouter',
    badgeKey: 'integrations.presets.paygBadge',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'google/gemini-2.0-flash-001',
    keyUrl: 'https://openrouter.ai/keys',
  },
] as const;

const CARDS: CardSpec[] = [
  {
    id: 'branding',
    titleKey: 'integrations.groups.branding.title',
    descriptionKey: 'integrations.groups.branding.description',
    refreshOnSave: true,
    fields: [
      {
        key: 'PRODUCT_NAME',
        labelKey: 'integrations.fields.PRODUCT_NAME',
        placeholderKey: 'integrations.placeholders.PRODUCT_NAME',
      },
      {
        key: 'COMPANY_NAME',
        labelKey: 'integrations.fields.COMPANY_NAME',
        placeholderKey: 'integrations.placeholders.COMPANY_NAME',
      },
      {
        key: 'LOGO_URL',
        labelKey: 'integrations.fields.LOGO_URL',
        placeholder: 'https://example.com/logo.svg',
      },
      {
        key: 'BRAND_COLOR',
        labelKey: 'integrations.fields.BRAND_COLOR',
        type: 'color',
        placeholder: '#E7CC8B',
      },
      {
        key: 'PRIMARY_AGENT',
        labelKey: 'integrations.fields.PRIMARY_AGENT',
        placeholderKey: 'integrations.placeholders.PRIMARY_AGENT',
      },
      {
        key: 'SUPPORT_EMAIL',
        labelKey: 'integrations.fields.SUPPORT_EMAIL',
        placeholder: 'support@yourdomain.com',
      },
      {
        key: 'LEGAL_TERMS_URL',
        labelKey: 'integrations.fields.LEGAL_TERMS_URL',
        placeholder: 'https://yourdomain.com/terms',
      },
      {
        key: 'LEGAL_PRIVACY_URL',
        labelKey: 'integrations.fields.LEGAL_PRIVACY_URL',
        placeholder: 'https://yourdomain.com/privacy',
      },
    ],
    computeBadge: (v) =>
      v('COMPANY_NAME') || v('LOGO_URL') || v('BRAND_COLOR') ? 'connected' : 'local',
  },
  {
    id: 'llm',
    titleKey: 'integrations.groups.llm.title',
    descriptionKey: 'integrations.groups.llm.description',
    testGroup: 'llm',
    keyLink: { labelKey: 'integrations.actions.getApiKey', href: 'https://openrouter.ai/keys' },
    fields: [
      {
        key: 'LLM_BASE_URL',
        labelKey: 'integrations.groups.llm.baseUrlLabel',
        placeholder: 'http://ollama:11434/v1',
        hintKey: 'integrations.groups.llm.ollamaHostHint',
      },
      {
        key: 'LLM_API_KEY',
        labelKey: 'integrations.groups.llm.apiKeyLabel',
        type: 'password',
        placeholder: 'sk-...',
      },
      {
        key: 'LLM_MODEL',
        labelKey: 'integrations.groups.llm.modelLabel',
        placeholder: 'llama3.2 / gemini-2.0-flash',
      },
      {
        key: 'LLM_VISION_MODEL',
        labelKey: 'integrations.groups.llm.visionModelLabel',
        placeholderKey: 'integrations.placeholders.LLM_VISION_MODEL',
      },
      {
        key: 'LLM_IMAGE_MODEL',
        labelKey: 'integrations.fields.LLM_IMAGE_MODEL',
        placeholderKey: 'integrations.placeholders.LLM_IMAGE_MODEL',
      },
      {
        key: 'LLM_JSON_MODE',
        labelKey: 'integrations.fields.LLM_JSON_MODE',
        type: 'select',
        options: [
          { value: 'auto', labelKey: 'integrations.options.jsonAuto' },
          { value: 'json_schema', labelKey: 'integrations.options.jsonSchema' },
          { value: 'json_object', labelKey: 'integrations.options.jsonObject' },
          { value: 'none', labelKey: 'integrations.options.jsonNone' },
        ],
      },
      {
        key: 'STT_BASE_URL',
        labelKey: 'integrations.groups.llm.sttBaseUrlLabel',
        placeholder: 'http://speaches:8000/v1',
      },
      {
        key: 'STT_API_KEY',
        labelKey: 'integrations.groups.llm.sttApiKeyLabel',
        type: 'password',
      },
      {
        key: 'STT_MODEL',
        labelKey: 'integrations.groups.llm.sttModelLabel',
        placeholder: 'whisper-large-v3-turbo',
      },
    ],
    computeBadge: (v) => (v('LLM_API_KEY') || v('LLM_BASE_URL') ? 'connected' : 'optional'),
  },
  {
    id: 'video',
    titleKey: 'integrations.groups.video.title',
    descriptionKey: 'integrations.groups.video.description',
    testGroup: 'video',
    keyLink: { labelKey: 'integrations.links.falKeys', href: 'https://fal.ai/dashboard/keys' },
    fields: [
      {
        key: 'VIDEO_ENGINE',
        labelKey: 'integrations.fields.VIDEO_ENGINE',
        type: 'select',
        options: [
          { value: 'slideshow', labelKey: 'integrations.options.videoSlideshow' },
          { value: 'openrouter', labelKey: 'integrations.options.videoOpenrouter' },
          { value: 'fal', labelKey: 'integrations.options.videoFal' },
          { value: 'google_veo', labelKey: 'integrations.options.videoVeo' },
        ],
      },
      { key: 'VIDEO_BASE_URL', labelKey: 'integrations.fields.VIDEO_BASE_URL' },
      { key: 'VIDEO_API_KEY', labelKey: 'integrations.fields.VIDEO_API_KEY', type: 'password' },
      { key: 'FAL_API_KEY', labelKey: 'integrations.fields.FAL_API_KEY', type: 'password' },
      {
        key: 'GOOGLE_AI_API_KEY',
        labelKey: 'integrations.fields.GOOGLE_AI_API_KEY',
        type: 'password',
      },
    ],
    computeBadge: (v) => {
      const eng = (v('VIDEO_ENGINE') || 'slideshow').toLowerCase();
      if (eng === 'slideshow') return 'local';
      return v('VIDEO_API_KEY') || v('FAL_API_KEY') || v('GOOGLE_AI_API_KEY') || v('LLM_API_KEY')
        ? 'connected'
        : 'optional';
    },
  },
  {
    id: 'tts',
    titleKey: 'integrations.groups.tts.title',
    descriptionKey: 'integrations.groups.tts.description',
    testGroup: 'tts',
    keyLink: {
      labelKey: 'integrations.links.elevenLabsKeys',
      href: 'https://elevenlabs.io/app/settings/api-keys',
    },
    fields: [
      {
        key: 'TTS_PROVIDER',
        labelKey: 'integrations.fields.TTS_PROVIDER',
        type: 'select',
        options: [
          { value: 'none', labelKey: 'integrations.options.ttsNone' },
          { value: 'openai', labelKey: 'integrations.options.ttsOpenai' },
          { value: 'elevenlabs', labelKey: 'integrations.options.ttsElevenlabs' },
        ],
      },
      {
        key: 'TTS_BASE_URL',
        labelKey: 'integrations.fields.TTS_BASE_URL',
        placeholder: 'http://kokoro:8880/v1',
      },
      { key: 'TTS_API_KEY', labelKey: 'integrations.fields.TTS_API_KEY', type: 'password' },
      {
        key: 'TTS_VOICE',
        labelKey: 'integrations.fields.TTS_VOICE',
        placeholder: 'af_heart / alloy',
      },
      {
        key: 'ELEVENLABS_API_KEY',
        labelKey: 'integrations.fields.ELEVENLABS_API_KEY',
        type: 'password',
      },
    ],
    computeBadge: (v) => {
      const p = (v('TTS_PROVIDER') || 'none').toLowerCase();
      if (p === 'none') return 'local';
      if (p === 'openai' && (v('TTS_BASE_URL') || v('TTS_API_KEY'))) return 'connected';
      if (p === 'elevenlabs' && (v('ELEVENLABS_API_KEY') || v('TTS_API_KEY'))) return 'connected';
      return 'optional';
    },
  },
  {
    id: 'storage',
    titleKey: 'integrations.groups.storage.title',
    descriptionKey: 'integrations.groups.storage.description',
    testGroup: 'storage',
    fields: [
      {
        key: 'STORAGE_DRIVER',
        labelKey: 'integrations.fields.STORAGE_DRIVER',
        type: 'select',
        options: [
          { value: 'local', labelKey: 'integrations.options.storageLocal' },
          { value: 's3', labelKey: 'integrations.options.storageS3' },
        ],
      },
      {
        key: 'STORAGE_DIR',
        labelKey: 'integrations.fields.STORAGE_DIR',
        placeholder: '/data/storage',
      },
      {
        key: 'S3_ENDPOINT',
        labelKey: 'integrations.fields.S3_ENDPOINT',
        placeholder: 'http://minio:9000',
      },
      { key: 'S3_BUCKET', labelKey: 'integrations.fields.S3_BUCKET', placeholder: 'media' },
      { key: 'S3_REGION', labelKey: 'integrations.fields.S3_REGION', placeholder: 'auto' },
      {
        key: 'S3_ACCESS_KEY_ID',
        labelKey: 'integrations.fields.S3_ACCESS_KEY_ID',
        type: 'password',
      },
      {
        key: 'S3_SECRET_ACCESS_KEY',
        labelKey: 'integrations.fields.S3_SECRET_ACCESS_KEY',
        type: 'password',
      },
      { key: 'S3_PUBLIC_BASE_URL', labelKey: 'integrations.fields.S3_PUBLIC_BASE_URL' },
      {
        key: 'S3_FORCE_PATH_STYLE',
        labelKey: 'integrations.fields.S3_FORCE_PATH_STYLE',
        type: 'select',
        options: [
          { value: 'false', labelKey: 'integrations.options.s3PathFalse' },
          { value: 'true', labelKey: 'integrations.options.s3PathTrue' },
        ],
      },
      {
        key: 'S3_PROXY_UPLOADS',
        labelKey: 'integrations.fields.S3_PROXY_UPLOADS',
        type: 'select',
        options: [
          { value: 'false', labelKey: 'integrations.options.s3ProxyAuto' },
          { value: 'true', labelKey: 'integrations.options.s3ProxyAlways' },
        ],
      },
    ],
    computeBadge: (v) => {
      if ((v('STORAGE_DRIVER') || 'local').toLowerCase() === 'local') return 'local';
      return v('S3_ENDPOINT') && v('S3_BUCKET') && v('S3_ACCESS_KEY_ID')
        ? 'connected'
        : 'optional';
    },
  },
  {
    id: 'email',
    titleKey: 'integrations.groups.email.title',
    descriptionKey: 'integrations.groups.email.description',
    testGroup: 'email',
    keyLink: { labelKey: 'integrations.links.resendKeys', href: 'https://resend.com/api-keys' },
    fields: [
      {
        key: 'EMAIL_PROVIDER',
        labelKey: 'integrations.fields.EMAIL_PROVIDER',
        type: 'select',
        options: [
          { value: 'log', labelKey: 'integrations.options.emailLog' },
          { value: 'smtp', labelKey: 'integrations.options.emailSmtp' },
          { value: 'resend', labelKey: 'integrations.options.emailResend' },
        ],
      },
      {
        key: 'EMAIL_FROM',
        labelKey: 'integrations.fields.EMAIL_FROM',
        placeholder: 'noreply@yourdomain.com',
      },
      {
        key: 'SMTP_HOST',
        labelKey: 'integrations.fields.SMTP_HOST',
        placeholder: 'smtp.mailgun.org',
      },
      { key: 'SMTP_PORT', labelKey: 'integrations.fields.SMTP_PORT', placeholder: '587' },
      { key: 'SMTP_USER', labelKey: 'integrations.fields.SMTP_USER' },
      { key: 'SMTP_PASS', labelKey: 'integrations.fields.SMTP_PASS', type: 'password' },
      {
        key: 'SMTP_SECURE',
        labelKey: 'integrations.fields.SMTP_SECURE',
        type: 'select',
        options: [
          { value: 'false', labelKey: 'integrations.options.smtpStarttls' },
          { value: 'true', labelKey: 'integrations.options.smtpTls' },
        ],
      },
      { key: 'RESEND_API_KEY', labelKey: 'integrations.fields.RESEND_API_KEY', type: 'password' },
    ],
    computeBadge: (v) => {
      const p = (v('EMAIL_PROVIDER') || 'log').toLowerCase();
      if (p === 'log') return 'local';
      if (p === 'smtp' && v('SMTP_HOST')) return 'connected';
      if (p === 'resend' && v('RESEND_API_KEY')) return 'connected';
      return 'optional';
    },
  },
  {
    id: 'telegram',
    titleKey: 'integrations.groups.messaging.telegramTitle',
    descriptionKey: 'integrations.groups.messaging.telegramDesc',
    testGroup: 'telegram',
    keyLink: { labelKey: 'integrations.links.botFather', href: 'https://t.me/BotFather' },
    fields: [
      {
        key: 'TELEGRAM_BOT_TOKEN',
        labelKey: 'integrations.groups.messaging.telegramTokenLabel',
        type: 'password',
        placeholder: '123456:ABC-DEF...',
      },
      {
        key: 'TELEGRAM_MODE',
        labelKey: 'integrations.groups.messaging.telegramModeLabel',
        type: 'select',
        options: [
          { value: 'polling', labelKey: 'integrations.groups.messaging.telegramPolling' },
          { value: 'webhook', labelKey: 'integrations.groups.messaging.telegramWebhook' },
        ],
      },
      {
        key: 'TELEGRAM_WEBHOOK_SECRET',
        labelKey: 'integrations.fields.TELEGRAM_WEBHOOK_SECRET',
        type: 'password',
      },
    ],
    computeBadge: (v) => (v('TELEGRAM_BOT_TOKEN') ? 'connected' : 'local'),
  },
  {
    id: 'whatsapp',
    titleKey: 'integrations.groups.messaging.whatsappTitle',
    descriptionKey: 'integrations.groups.messaging.whatsappDesc',
    testGroup: 'whatsapp',
    keyLink: {
      labelKey: 'integrations.links.metaConsole',
      href: 'https://developers.facebook.com/apps',
    },
    fields: [
      {
        key: 'WA_TRANSPORT',
        labelKey: 'integrations.groups.messaging.whatsappTransportLabel',
        type: 'select',
        options: [
          { value: 'disabled', labelKey: 'integrations.groups.messaging.whatsappDisabled' },
          { value: 'meta-cloud', labelKey: 'integrations.groups.messaging.whatsappMetaCloud' },
          { value: 'evolution', labelKey: 'integrations.groups.messaging.whatsappEvolution' },
        ],
      },
      {
        key: 'WA_META_ACCESS_TOKEN',
        labelKey: 'integrations.groups.messaging.metaAccessTokenLabel',
        type: 'password',
      },
      {
        key: 'WA_META_PHONE_NUMBER_ID',
        labelKey: 'integrations.groups.messaging.metaPhoneNumberIdLabel',
      },
      {
        key: 'WA_META_DISPLAY_PHONE_NUMBER',
        labelKey: 'integrations.fields.WA_META_DISPLAY_PHONE_NUMBER',
        placeholder: '+15551234567',
      },
      {
        key: 'WA_META_VERIFY_TOKEN',
        labelKey: 'integrations.groups.messaging.metaVerifyTokenLabel',
        type: 'password',
      },
      {
        key: 'WA_META_APP_SECRET',
        labelKey: 'integrations.groups.messaging.metaAppSecretLabel',
        type: 'password',
      },
      {
        key: 'EVOLUTION_API_URL',
        labelKey: 'integrations.groups.messaging.evolutionUrlLabel',
        placeholder: 'http://evolution:8080',
      },
      {
        key: 'EVOLUTION_API_KEY',
        labelKey: 'integrations.groups.messaging.evolutionApiKeyLabel',
        type: 'password',
      },
      {
        key: 'EVOLUTION_INSTANCE_NAME',
        labelKey: 'integrations.groups.messaging.evolutionInstanceLabel',
        placeholder: 'agency-main',
      },
    ],
    computeBadge: (v) => {
      const tr = (v('WA_TRANSPORT') || 'disabled').toLowerCase();
      if (tr === 'disabled') return 'optional';
      if (tr === 'meta-cloud' && v('WA_META_ACCESS_TOKEN') && v('WA_META_PHONE_NUMBER_ID')) {
        return 'connected';
      }
      if (tr === 'evolution' && v('EVOLUTION_API_URL') && v('EVOLUTION_API_KEY')) {
        return 'connected';
      }
      return 'optional';
    },
  },
  {
    id: 'google_calendar',
    titleKey: 'integrations.groups.calendar.title',
    descriptionKey: 'integrations.groups.calendar.description',
    testGroup: 'google_calendar',
    keyLink: {
      labelKey: 'integrations.links.googleConsole',
      href: 'https://console.cloud.google.com/apis/credentials',
    },
    fields: [
      { key: 'GOOGLE_CALENDAR_CLIENT_ID', labelKey: 'integrations.fields.GOOGLE_CALENDAR_CLIENT_ID' },
      {
        key: 'GOOGLE_CALENDAR_CLIENT_SECRET',
        labelKey: 'integrations.fields.GOOGLE_CALENDAR_CLIENT_SECRET',
        type: 'password',
      },
    ],
    computeBadge: (v) =>
      v('GOOGLE_CALENDAR_CLIENT_ID') && v('GOOGLE_CALENDAR_CLIENT_SECRET')
        ? 'connected'
        : 'optional',
  },
  {
    id: 'google_oauth',
    titleKey: 'integrations.groups.oauth.title',
    descriptionKey: 'integrations.groups.oauth.description',
    testGroup: 'google_oauth',
    keyLink: {
      labelKey: 'integrations.links.googleConsole',
      href: 'https://console.cloud.google.com/apis/credentials',
    },
    fields: [
      {
        key: 'REGISTRATION_MODE',
        labelKey: 'integrations.fields.REGISTRATION_MODE',
        type: 'select',
        options: [
          { value: 'invite', labelKey: 'integrations.options.regInvite' },
          { value: 'open', labelKey: 'integrations.options.regOpen' },
          { value: 'closed', labelKey: 'integrations.options.regClosed' },
        ],
      },
      { key: 'AUTH_GOOGLE_ID', labelKey: 'integrations.fields.AUTH_GOOGLE_ID' },
      {
        key: 'AUTH_GOOGLE_SECRET',
        labelKey: 'integrations.fields.AUTH_GOOGLE_SECRET',
        type: 'password',
      },
    ],
    computeBadge: (v) => (v('AUTH_GOOGLE_ID') && v('AUTH_GOOGLE_SECRET') ? 'connected' : 'local'),
  },
  {
    id: 'geocoding',
    titleKey: 'integrations.groups.geocoding.title',
    descriptionKey: 'integrations.groups.geocoding.description',
    testGroup: 'geocoding',
    fields: [
      {
        key: 'GEOCODER_BASE_URL',
        labelKey: 'integrations.fields.GEOCODER_BASE_URL',
        placeholder: 'https://nominatim.openstreetmap.org/search',
      },
      {
        key: 'GEOCODER_USER_AGENT',
        labelKey: 'integrations.fields.GEOCODER_USER_AGENT',
        placeholder: 'AgencyApp/1.0 (contact@yourdomain.com)',
      },
      { key: 'GEOCODER_API_KEY', labelKey: 'integrations.fields.GEOCODER_API_KEY', type: 'password' },
      {
        key: 'CAPTCHA_PROVIDER',
        labelKey: 'integrations.fields.CAPTCHA_PROVIDER',
        type: 'select',
        options: [
          { value: 'none', labelKey: 'integrations.options.captchaNone' },
          { value: 'altcha', labelKey: 'integrations.options.captchaAltcha' },
          { value: 'turnstile', labelKey: 'integrations.options.captchaTurnstile' },
        ],
      },
      { key: 'TURNSTILE_SITE_KEY', labelKey: 'integrations.fields.TURNSTILE_SITE_KEY' },
      {
        key: 'TURNSTILE_SECRET_KEY',
        labelKey: 'integrations.fields.TURNSTILE_SECRET_KEY',
        type: 'password',
      },
    ],
    computeBadge: () => 'local',
  },
  {
    id: 'seo',
    titleKey: 'integrations.groups.seo.title',
    descriptionKey: 'integrations.groups.seo.description',
    fields: [
      {
        key: 'GOOGLE_SITE_VERIFICATION',
        labelKey: 'integrations.fields.GOOGLE_SITE_VERIFICATION',
        placeholder: 'google-site-verification token',
      },
      {
        key: 'BING_SITE_VERIFICATION',
        labelKey: 'integrations.fields.BING_SITE_VERIFICATION',
        placeholder: 'Bing Webmaster msvalidate.01 token',
      },
      {
        key: 'INDEXNOW_KEY',
        labelKey: 'integrations.fields.INDEXNOW_KEY',
        placeholder: '32-char hex key for instant Bing/ChatGPT indexing',
      },
      {
        key: 'AI_CRAWLERS_POLICY',
        labelKey: 'integrations.fields.AI_CRAWLERS_POLICY',
        type: 'select',
        options: [
          { value: 'allow', labelKey: 'integrations.options.aiCrawlersAllow' },
          { value: 'search-only', labelKey: 'integrations.options.aiCrawlersSearchOnly' },
          { value: 'block', labelKey: 'integrations.options.aiCrawlersBlock' },
        ],
      },
      {
        key: 'PUBLIC_AI_DISCOVERY_ENABLED',
        labelKey: 'integrations.fields.PUBLIC_AI_DISCOVERY_ENABLED',
        type: 'select',
        options: [
          { value: 'true', labelKey: 'integrations.options.aiDiscoveryEnabled' },
          { value: 'false', labelKey: 'integrations.options.aiDiscoveryDisabled' },
        ],
      },
    ],
    computeBadge: (v) =>
      v('GOOGLE_SITE_VERIFICATION') || v('BING_SITE_VERIFICATION') || v('INDEXNOW_KEY')
        ? 'connected'
        : 'local',
  },
];

function StatusBadge({
  kind,
  labels,
}: {
  kind: BadgeKind;
  labels: { connected: string; local: string; optional: string };
}) {
  if (kind === 'connected') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-0.5 font-mono text-[10.5px] uppercase tracking-[0.12em] text-emerald-200">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-300" />
        {labels.connected}
      </span>
    );
  }
  if (kind === 'local') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-sand-300/30 bg-sand-300/10 px-2.5 py-0.5 font-mono text-[10.5px] uppercase tracking-[0.12em] text-sand-200">
        <span className="h-1.5 w-1.5 rounded-full bg-sand-200" />
        {labels.local}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-0.5 font-mono text-[10.5px] uppercase tracking-[0.12em] text-neutral-400">
      {labels.optional}
    </span>
  );
}

function SourcePill({
  source,
  labels,
}: {
  source: SettingSource | undefined;
  labels: { db: string; env: string; defaultVal: string };
}) {
  if (!source || source === 'unset') return null;
  if (source === 'db') {
    return (
      <span className="rounded bg-sand-300/15 px-1.5 py-0.5 font-mono text-[9.5px] font-medium uppercase tracking-[0.08em] text-sand-200">
        {labels.db}
      </span>
    );
  }
  if (source === 'env') {
    return (
      <span className="rounded bg-sky-400/15 px-1.5 py-0.5 font-mono text-[9.5px] font-medium uppercase tracking-[0.08em] text-sky-200">
        {labels.env}
      </span>
    );
  }
  return (
    <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[9.5px] font-medium uppercase tracking-[0.08em] text-neutral-400">
      {labels.defaultVal}
    </span>
  );
}

export function IntegrationsHub() {
  const router = useRouter();
  const t = useTranslations('settings');
  const [loading, setLoading] = useState(true);
  const [locked, setLocked] = useState(false);
  const [serverItems, setServerItems] = useState<Record<string, AdminSettingItem>>({});
  // Editable draft values. Secret inputs stay empty ('') when unchanged!
  const [values, setValues] = useState<Record<string, string>>({});
  const [dirtyKeys, setDirtyKeys] = useState<Set<string>>(new Set());
  const [clearedSecrets, setClearedSecrets] = useState<Set<string>>(new Set());
  const [savingCard, setSavingCard] = useState<string | null>(null);
  const [resettingCard, setResettingCard] = useState<string | null>(null);
  const [testingCard, setTestingCard] = useState<string | null>(null);
  const [cardStatus, setCardStatus] = useState<
    Record<string, { ok: boolean; message: string; latencyMs?: number }>
  >({});
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch('/api/admin/settings', { cache: 'no-store' });
      if (!res.ok) {
        setLoadError(t('integrations.actions.loadError'));
        setLoading(false);
        return;
      }
      const data = (await res.json()) as {
        locked: boolean;
        settings: AdminSettingItem[];
      };
      setLocked(data.locked);
      const nextMeta: Record<string, AdminSettingItem> = {};
      const nextVals: Record<string, string> = {};
      for (const item of data.settings) {
        nextMeta[item.key] = item;
        // Keep password/secret inputs blank when unchanged so masked previews never poison input.
        nextVals[item.key] = item.isSecret ? '' : (item.value ?? '');
      }
      setServerItems(nextMeta);
      setValues(nextVals);
      setDirtyKeys(new Set());
      setClearedSecrets(new Set());
    } catch {
      setLoadError(t('integrations.actions.networkError'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  function onFieldChange(key: string, nextVal: string) {
    setValues((prev) => ({ ...prev, [key]: nextVal }));
    setDirtyKeys((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    setClearedSecrets((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  }

  function onClearSecret(key: string) {
    setValues((prev) => ({ ...prev, [key]: '' }));
    setDirtyKeys((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    setClearedSecrets((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  }

  function applyLlmPreset(preset: (typeof LLM_QUICK_PRESETS)[number]) {
    onFieldChange('LLM_BASE_URL', preset.baseUrl);
    onFieldChange('LLM_MODEL', preset.model);
  }

  function effectiveValue(key: string): string {
    const meta = serverItems[key];
    if (meta?.isSecret) {
      if (clearedSecrets.has(key)) return '';
      const typed = (values[key] ?? '').trim();
      if (typed) return typed;
      return meta.value ?? '';
    }
    return (values[key] ?? '').trim();
  }

  function mergeReturnedSettings(
    returned: AdminSettingItem[],
    savedKeys: Set<string>,
  ) {
    const nextMeta: Record<string, AdminSettingItem> = {};
    for (const item of returned) nextMeta[item.key] = item;
    setServerItems((prev) => ({ ...prev, ...nextMeta }));

    // Preserve unsaved edits in OTHER cards — only refresh keys belonging to the saved card
    // or keys that are not currently dirty.
    setValues((prev) => {
      const next = { ...prev };
      for (const item of returned) {
        if (savedKeys.has(item.key) || !dirtyKeys.has(item.key)) {
          next[item.key] = item.isSecret ? '' : (item.value ?? '');
        }
      }
      return next;
    });
    setDirtyKeys((prev) => {
      const next = new Set(prev);
      for (const k of savedKeys) next.delete(k);
      return next;
    });
    setClearedSecrets((prev) => {
      const next = new Set(prev);
      for (const k of savedKeys) next.delete(k);
      return next;
    });
  }

  async function handleSaveCard(card: CardSpec) {
    setSavingCard(card.id);
    setCardStatus((prev) => {
      const next = { ...prev };
      delete next[card.id];
      return next;
    });

    const payload: Record<string, string | null> = {};
    const cardKeySet = new Set(card.fields.map((f) => f.key));
    for (const f of card.fields) {
      if (!dirtyKeys.has(f.key)) continue;
      if (f.type === 'password') {
        if (clearedSecrets.has(f.key)) {
          payload[f.key] = null;
        } else {
          const raw = (values[f.key] ?? '').trim();
          if (raw) payload[f.key] = raw;
        }
      } else {
        const raw = (values[f.key] ?? '').trim();
        payload[f.key] = raw === '' ? null : raw;
      }
    }

    if (Object.keys(payload).length === 0) {
      setCardStatus((prev) => ({
        ...prev,
        [card.id]: { ok: true, message: t('integrations.actions.noChanges') },
      }));
      setSavingCard(null);
      return;
    }

    try {
      const res = await fetch('/api/admin/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: payload }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        error?: string;
        settings?: AdminSettingItem[];
      };
      if (!res.ok) {
        setCardStatus((prev) => ({
          ...prev,
          [card.id]: {
            ok: false,
            message: data.message || data.error || t('integrations.actions.saveError'),
          },
        }));
      } else {
        if (data.settings) {
          mergeReturnedSettings(data.settings, cardKeySet);
        }
        setCardStatus((prev) => ({
          ...prev,
          [card.id]: { ok: true, message: t('integrations.actions.saved') },
        }));
        if (card.refreshOnSave) {
          router.refresh();
        }
      }
    } catch {
      setCardStatus((prev) => ({
        ...prev,
        [card.id]: { ok: false, message: t('integrations.actions.networkError') },
      }));
    } finally {
      setSavingCard(null);
    }
  }

  async function handleResetCardToEnv(card: CardSpec) {
    const dbKeys = card.fields
      .map((f) => f.key)
      .filter((k) => serverItems[k]?.source === 'db');
    if (dbKeys.length === 0) return;

    setResettingCard(card.id);
    setCardStatus((prev) => {
      const next = { ...prev };
      delete next[card.id];
      return next;
    });

    const payload: Record<string, null> = {};
    for (const k of dbKeys) payload[k] = null;

    try {
      const res = await fetch('/api/admin/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: payload }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        error?: string;
        settings?: AdminSettingItem[];
      };
      if (!res.ok) {
        setCardStatus((prev) => ({
          ...prev,
          [card.id]: {
            ok: false,
            message: data.message || data.error || t('integrations.actions.saveError'),
          },
        }));
      } else {
        if (data.settings) {
          mergeReturnedSettings(data.settings, new Set(card.fields.map((f) => f.key)));
        }
        setCardStatus((prev) => ({
          ...prev,
          [card.id]: { ok: true, message: t('integrations.actions.resetDone') },
        }));
        if (card.refreshOnSave) {
          router.refresh();
        }
      }
    } catch {
      setCardStatus((prev) => ({
        ...prev,
        [card.id]: { ok: false, message: t('integrations.actions.networkError') },
      }));
    } finally {
      setResettingCard(null);
    }
  }

  async function handleTestCard(card: CardSpec) {
    if (!card.testGroup) return;
    setTestingCard(card.id);
    const overrides: Record<string, string> = {};
    for (const f of card.fields) {
      if (!dirtyKeys.has(f.key)) continue;
      const raw = (values[f.key] ?? '').trim();
      if (raw) {
        overrides[f.key] = raw;
      }
    }
    try {
      const res = await fetch(`/api/admin/integrations/${card.testGroup}/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ overrides }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        latencyMs?: number;
      };
      setCardStatus((prev) => ({
        ...prev,
        [card.id]: {
          ok: Boolean(data.ok),
          message:
            data.message ||
            (data.ok
              ? t('integrations.actions.testOk')
              : t('integrations.actions.testFailed')),
          latencyMs: data.latencyMs,
        },
      }));
    } catch {
      setCardStatus((prev) => ({
        ...prev,
        [card.id]: { ok: false, message: t('integrations.actions.networkError') },
      }));
    } finally {
      setTestingCard(null);
    }
  }

  if (loading) {
    return (
      <div className="space-y-4">
        {[1, 2, 3].map((i) => (
          <div
            key={i}
            className="h-40 animate-pulse rounded-2xl border border-white/[0.06] bg-white/[0.02]"
          />
        ))}
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="rounded-xl border border-rose-400/30 bg-rose-500/10 p-4 text-[13.5px] text-rose-100">
        {loadError}
      </div>
    );
  }

  const badgeLabels = {
    connected: t('integrations.badges.connected'),
    local: t('integrations.badges.localBuiltIn'),
    optional: t('integrations.badges.optionalNotConfigured'),
  };
  const sourceLabels = {
    db: t('integrations.sources.db'),
    env: t('integrations.sources.env'),
    defaultVal: t('integrations.sources.default'),
  };

  return (
    <div className="space-y-6">
      {locked && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-400/30 bg-amber-400/[0.06] p-4 text-[13px] text-amber-100">
          <LockSimple size={18} className="mt-0.5 shrink-0" />
          <div>
            <p className="font-medium">{t('integrations.lockedByEnvTitle')}</p>
            <p className="mt-0.5 text-amber-100/80">{t('integrations.lockedByEnvNotice')}</p>
          </div>
        </div>
      )}

      <div className="grid gap-6">
        {CARDS.map((card) => {
          const badge = card.computeBadge(effectiveValue);
          const status = cardStatus[card.id];
          const isSaving = savingCard === card.id;
          const isResetting = resettingCard === card.id;
          const isTesting = testingCard === card.id;
          const hasDbOverrides = card.fields.some(
            (f) => serverItems[f.key]?.source === 'db',
          );
          const showEvolutionWarning =
            card.id === 'whatsapp' &&
            (effectiveValue('WA_TRANSPORT') || '').toLowerCase() === 'evolution';

          return (
            <section
              key={card.id}
              data-testid={`integration-card-${card.id}`}
              className="rounded-2xl border border-white/[0.08] bg-white/[0.02] p-5 md:p-6"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="max-w-2xl">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h3 className="font-display text-[19px] font-medium text-neutral-50">
                      {t(card.titleKey as 'integrations.groups.llm.title')}
                    </h3>
                    <StatusBadge kind={badge} labels={badgeLabels} />
                  </div>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-neutral-400">
                    {t(card.descriptionKey as 'integrations.groups.llm.description')}
                  </p>
                </div>
                {card.keyLink && (
                  <a
                    href={card.keyLink.href}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-full border border-white/10 px-3 py-1.5 text-[12px] font-medium text-sand-200 transition hover:border-sand-300/40 hover:text-sand-100"
                  >
                    {t(card.keyLink.labelKey as 'integrations.actions.getApiKey')}
                    <ArrowSquareOut size={13} />
                  </a>
                )}
              </div>

              {/* Quick-fill provider chips on the LLM card */}
              {card.id === 'llm' && !locked && (
                <div className="mt-4 space-y-2 rounded-xl border border-white/[0.06] bg-white/[0.015] p-3.5">
                  <p className="font-mono text-[10.5px] uppercase tracking-[0.14em] text-neutral-400">
                    {t('integrations.presets.heading')}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {LLM_QUICK_PRESETS.map((preset) => {
                      const active =
                        (values.LLM_BASE_URL ?? '').trim() === preset.baseUrl;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => applyLlmPreset(preset)}
                          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12px] transition ${
                            active
                              ? 'border-sand-300/60 bg-sand-300/15 text-sand-100'
                              : 'border-white/10 bg-white/[0.02] text-neutral-300 hover:border-white/25 hover:text-neutral-100'
                          }`}
                        >
                          <span>{t(preset.labelKey as 'integrations.presets.ollama')}</span>
                          <span className="font-mono text-[10px] opacity-75">
                            {t(preset.badgeKey as 'integrations.presets.localBadge')}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {showEvolutionWarning && (
                <div className="mt-4 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-amber-100">
                  <strong className="font-semibold">
                    {t('integrations.groups.messaging.evolutionTosTitle')}:
                  </strong>{' '}
                  {t('integrations.groups.messaging.evolutionTosWarning')}
                </div>
              )}

              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                {card.fields.map((field) => {
                  const val = values[field.key] ?? '';
                  const meta = serverItems[field.key];
                  const isSecretConfigured =
                    field.type === 'password' &&
                    Boolean(meta?.value) &&
                    !clearedSecrets.has(field.key);
                  const placeholder = field.placeholderKey
                    ? t(field.placeholderKey as 'integrations.placeholders.PRODUCT_NAME')
                    : (field.placeholder ??
                      (field.type === 'password'
                        ? isSecretConfigured
                          ? t('integrations.actions.secretSetPlaceholder')
                          : ''
                        : ''));

                  return (
                    <div key={field.key} className="flex flex-col gap-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label
                          htmlFor={`setting-${field.key}`}
                          className="font-mono text-[11px] uppercase tracking-[0.12em] text-neutral-400"
                        >
                          {t(field.labelKey as 'integrations.groups.llm.baseUrlLabel')}
                        </label>
                        <div className="flex items-center gap-1.5">
                          {isSecretConfigured && (
                            <span className="inline-flex items-center gap-1 rounded bg-emerald-400/15 px-1.5 py-0.5 font-mono text-[9.5px] text-emerald-200">
                              {t('integrations.actions.secretConfiguredBadge', {
                                preview: meta?.value ?? '••••',
                              })}
                            </span>
                          )}
                          {field.type === 'password' && clearedSecrets.has(field.key) && (
                            <span className="rounded bg-amber-400/15 px-1.5 py-0.5 font-mono text-[9.5px] text-amber-200">
                              {t('integrations.actions.secretPendingClear')}
                            </span>
                          )}
                          <SourcePill source={meta?.source} labels={sourceLabels} />
                        </div>
                      </div>

                      {field.type === 'select' && field.options ? (
                        <select
                          id={`setting-${field.key}`}
                          disabled={locked}
                          value={val || field.options[0]?.value || ''}
                          onChange={(e) => onFieldChange(field.key, e.target.value)}
                          className="rounded-lg border border-white/10 bg-canvas px-3 py-2 text-[13.5px] text-neutral-100 outline-none focus:border-sand-300/50 disabled:opacity-50"
                        >
                          {field.options.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {t(opt.labelKey as 'integrations.options.jsonAuto')}
                            </option>
                          ))}
                        </select>
                      ) : field.type === 'color' ? (
                        <div className="flex items-center gap-2">
                          <input
                            type="color"
                            disabled={locked}
                            aria-label={t(field.labelKey as 'integrations.fields.BRAND_COLOR')}
                            value={/^#[0-9a-f]{6}$/i.test(val) ? val : '#E7CC8B'}
                            onChange={(e) => onFieldChange(field.key, e.target.value)}
                            className="h-9 w-11 shrink-0 cursor-pointer rounded-lg border border-white/15 bg-transparent p-0.5 disabled:opacity-50"
                          />
                          <input
                            id={`setting-${field.key}`}
                            type="text"
                            disabled={locked}
                            value={val}
                            onChange={(e) => onFieldChange(field.key, e.target.value)}
                            placeholder={placeholder}
                            autoComplete="off"
                            className="min-w-0 flex-1 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 font-mono text-[13px] text-neutral-100 placeholder:text-neutral-500 outline-none focus:border-sand-300/50 disabled:opacity-50"
                          />
                        </div>
                      ) : field.type === 'password' ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            id={`setting-${field.key}`}
                            type="password"
                            disabled={locked}
                            value={val}
                            onChange={(e) => onFieldChange(field.key, e.target.value)}
                            placeholder={placeholder}
                            autoComplete="new-password"
                            className="min-w-0 flex-1 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 font-mono text-[13px] text-neutral-100 placeholder:text-neutral-500 outline-none focus:border-sand-300/50 disabled:opacity-50"
                          />
                          {!locked && isSecretConfigured && (
                            <button
                              type="button"
                              onClick={() => onClearSecret(field.key)}
                              title={t('integrations.actions.clearSecret')}
                              aria-label={t('integrations.actions.clearSecret')}
                              className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border border-white/10 px-2.5 text-[11.5px] text-neutral-300 transition hover:border-rose-400/40 hover:text-rose-200"
                            >
                              <X size={13} />
                              {t('integrations.actions.clear')}
                            </button>
                          )}
                        </div>
                      ) : (
                        <input
                          id={`setting-${field.key}`}
                          type="text"
                          disabled={locked}
                          value={val}
                          onChange={(e) => onFieldChange(field.key, e.target.value)}
                          placeholder={placeholder}
                          autoComplete="off"
                          className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 font-mono text-[13px] text-neutral-100 placeholder:text-neutral-500 outline-none focus:border-sand-300/50 disabled:opacity-50"
                        />
                      )}

                      {field.hintKey && (
                        <p className="text-[11.5px] leading-snug text-neutral-500">
                          {t(field.hintKey as 'integrations.groups.llm.ollamaHostHint')}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>

              {status && (
                <div
                  role="status"
                  className={`mt-4 flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-[13px] ${
                    status.ok
                      ? 'border-emerald-400/25 bg-emerald-400/[0.07] text-emerald-100'
                      : 'border-rose-400/30 bg-rose-500/10 text-rose-100'
                  }`}
                >
                  {status.ok ? (
                    <CheckCircle size={16} weight="fill" className="shrink-0 text-emerald-300" />
                  ) : (
                    <WarningCircle size={16} weight="fill" className="shrink-0 text-rose-300" />
                  )}
                  <span>
                    {status.message}
                    {typeof status.latencyMs === 'number' ? ` (${status.latencyMs}ms)` : ''}
                  </span>
                </div>
              )}

              <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-white/[0.06] pt-4">
                {!locked && (
                  <button
                    type="button"
                    disabled={isSaving || isResetting}
                    onClick={() => handleSaveCard(card)}
                    className="inline-flex items-center gap-1.5 rounded-full bg-sand-200 px-4 py-2 text-[13px] font-medium text-neutral-950 transition hover:bg-sand-100 disabled:opacity-50"
                  >
                    <FloppyDisk size={15} weight="bold" />
                    {isSaving
                      ? t('integrations.actions.saving')
                      : t('integrations.actions.save')}
                  </button>
                )}
                {card.testGroup && (
                  <button
                    type="button"
                    disabled={isTesting}
                    onClick={() => handleTestCard(card)}
                    className="inline-flex items-center gap-1.5 rounded-full border border-white/15 px-4 py-2 text-[13px] font-medium text-neutral-200 transition hover:border-sand-300/40 hover:text-sand-100 disabled:opacity-50"
                  >
                    <PlugsConnected size={15} />
                    {isTesting
                      ? t('integrations.actions.testing')
                      : t('integrations.actions.testConnection')}
                  </button>
                )}
                {!locked && hasDbOverrides && (
                  <button
                    type="button"
                    disabled={isResetting || isSaving}
                    onClick={() => handleResetCardToEnv(card)}
                    className="ml-auto inline-flex items-center gap-1.5 rounded-full border border-white/10 px-3.5 py-2 text-[12.5px] font-medium text-neutral-400 transition hover:border-amber-400/40 hover:text-amber-200 disabled:opacity-50"
                  >
                    <ArrowCounterClockwise size={14} />
                    {isResetting
                      ? t('integrations.actions.resetting')
                      : t('integrations.actions.resetToEnv')}
                  </button>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

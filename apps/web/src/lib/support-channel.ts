import { env } from '@/env';
import { tzLabel } from '@/lib/tz-label';

/**
 * ONE resolved answer to "how do I get help", shared by the marketing site, the
 * app and billing email.
 *
 * Market-agnostic by construction:
 *  - the desk window is stored in UTC and RENDERED in the reader's timezone,
 *    so a UAE or Brazilian agent is never quietly told a Buenos Aires clock;
 *  - the WhatsApp number is optional and comes from env. When it is unset we
 *    advertise no WhatsApp channel at all rather than inventing one;
 *  - nothing here hardcodes a country, currency or language.
 */
export type SupportPlan = 'anonymous' | 'solo' | 'pro' | 'custom';

export const SUPPORT_DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type SupportDay = (typeof SUPPORT_DAY_KEYS)[number];

export interface SupportChannelConfig {
  email: string;
  /** E.164, or null when the operator has not published a support WhatsApp. */
  whatsappE164: string | null;
  /** 'HH:MM-HH:MM' in UTC. */
  hoursUtc: string;
  days: readonly SupportDay[];
}

export const DEFAULT_SUPPORT_CONFIG: SupportChannelConfig = {
  email: 'support@localhost',
  whatsappE164: null,
  hoursUtc: '12:00-21:00',
  days: ['mon', 'tue', 'wed', 'thu', 'fri'],
};

/** Hours until a human replies. Pro and Custom buy a tighter target. */
const RESPONSE_TARGET_HOURS: Record<SupportPlan, number> = {
  anonymous: 48,
  solo: 24,
  pro: 8,
  custom: 4,
};

/** Plans that get the WhatsApp channel (when one is configured at all). */
const WHATSAPP_PLANS: ReadonlySet<SupportPlan> = new Set<SupportPlan>(['pro', 'custom']);

export interface SupportWindow {
  days: readonly SupportDay[];
  /** 'HH:MM' in the reader's timezone. */
  startLocal: string;
  endLocal: string;
  /** Human label for the reader's zone, e.g. 'Dubai (GMT+4)'. 'UTC' when unknown. */
  timezoneLabel: string;
  /** True when the converted window runs past local midnight. */
  crossesMidnight: boolean;
}

export interface ResolvedSupportChannel {
  plan: SupportPlan;
  email: string;
  emailHref: string;
  whatsappE164: string | null;
  whatsappHref: string | null;
  responseTargetHours: number;
  window: SupportWindow;
}

const HHMM_RANGE = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;

function parseHoursUtc(value: string): { start: string; end: string } {
  const source = HHMM_RANGE.test(value) ? value : DEFAULT_SUPPORT_CONFIG.hoursUtc;
  const [start, end] = source.split('-');
  return { start: start!, end: end! };
}

function parseDays(days: readonly string[]): readonly SupportDay[] {
  const valid = days.filter((d): d is SupportDay =>
    (SUPPORT_DAY_KEYS as readonly string[]).includes(d),
  );
  return valid.length > 0 ? valid : DEFAULT_SUPPORT_CONFIG.days;
}

/** 'HH:MM' UTC rendered as 'HH:MM' in `timeZone`, on the day of `at`. */
function renderInZone(hhmm: string, timeZone: string, at: Date): string {
  const [hour, minute] = hhmm.split(':').map(Number);
  const instant = new Date(
    Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate(), hour, minute),
  );
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(instant);
  const h = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const m = parts.find((p) => p.type === 'minute')?.value ?? '00';
  // en-GB renders midnight as '24' in some ICU builds; normalize.
  return `${h === '24' ? '00' : h}:${m}`;
}

/** A timezone we can actually format in, or 'UTC'. Never a country default. */
function safeZone(timezone: string | null | undefined): string {
  if (!timezone) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: timezone }).format(new Date());
    return timezone;
  } catch {
    return 'UTC';
  }
}

export function configFromEnv(): SupportChannelConfig {
  const whatsapp = env.SUPPORT_WHATSAPP_E164?.trim();
  return {
    email: env.SUPPORT_EMAIL,
    whatsappE164: whatsapp && whatsapp.length > 0 ? whatsapp : null,
    hoursUtc: env.SUPPORT_HOURS_UTC,
    days: parseDays(env.SUPPORT_DAYS.split(',').map((d) => d.trim().toLowerCase())),
  };
}

export function resolveSupportChannel({
  plan,
  timezone,
  now = new Date(),
  config = configFromEnv(),
}: {
  plan: SupportPlan;
  timezone?: string | null;
  now?: Date;
  config?: SupportChannelConfig;
}): ResolvedSupportChannel {
  const zone = safeZone(timezone);
  const { start, end } = parseHoursUtc(config.hoursUtc);
  const startLocal = renderInZone(start, zone, now);
  const endLocal = renderInZone(end, zone, now);
  const showWhatsapp = WHATSAPP_PLANS.has(plan) && Boolean(config.whatsappE164);
  const digits = config.whatsappE164?.replace(/[^\d]/g, '') ?? '';

  return {
    plan,
    email: config.email,
    emailHref: `mailto:${config.email}`,
    whatsappE164: showWhatsapp ? config.whatsappE164 : null,
    whatsappHref: showWhatsapp && digits ? `https://wa.me/${digits}` : null,
    responseTargetHours: RESPONSE_TARGET_HOURS[plan],
    window: {
      days: parseDays(config.days),
      startLocal,
      endLocal,
      timezoneLabel: zone === 'UTC' ? 'UTC' : (tzLabel(zone, now) ?? zone),
      crossesMidnight: endLocal <= startLocal,
    },
  };
}

/**
 * Single plain-text line for transactional email. `packages/pipeline` must not
 * import app code, so the caller resolves the channel and passes this string in.
 */
export function supportEmailLine(channel: ResolvedSupportChannel): string {
  const wa = channel.whatsappHref ? ` or WhatsApp ${channel.whatsappE164}` : '';
  return `Need help? Write to ${channel.email}${wa}. We reply within ${channel.responseTargetHours} hours on working days.`;
}

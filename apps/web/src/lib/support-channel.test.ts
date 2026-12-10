import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SUPPORT_CONFIG,
  resolveSupportChannel,
  supportEmailLine,
  type SupportChannelConfig,
} from './support-channel';

// Fixed reference instant so DST cannot make these assertions flaky.
const AT = new Date('2026-07-24T12:00:00.000Z');

const CONFIG: SupportChannelConfig = {
  email: 'help@example.com',
  whatsappE164: '+15550000000',
  hoursUtc: '12:00-21:00',
  days: ['mon', 'tue', 'wed', 'thu', 'fri'],
};

describe('resolveSupportChannel', () => {
  it('renders the desk window in an Argentine agent timezone', () => {
    const r = resolveSupportChannel({
      plan: 'solo',
      timezone: 'America/Argentina/Buenos_Aires',
      now: AT,
      config: CONFIG,
    });
    expect(r.window.startLocal).toBe('09:00');
    expect(r.window.endLocal).toBe('18:00');
    expect(r.window.crossesMidnight).toBe(false);
    expect(r.window.timezoneLabel).toContain('Buenos Aires');
  });

  it('renders the same window in a UAE timezone and flags the midnight wrap', () => {
    const r = resolveSupportChannel({
      plan: 'pro',
      timezone: 'Asia/Dubai',
      now: AT,
      config: CONFIG,
    });
    expect(r.window.startLocal).toBe('16:00');
    expect(r.window.endLocal).toBe('01:00');
    expect(r.window.crossesMidnight).toBe(true);
    expect(r.window.timezoneLabel).toContain('Dubai');
  });

  it('falls back to UTC when the agent has no timezone', () => {
    const r = resolveSupportChannel({ plan: 'solo', timezone: null, now: AT, config: CONFIG });
    expect(r.window.startLocal).toBe('12:00');
    expect(r.window.endLocal).toBe('21:00');
    expect(r.window.timezoneLabel).toBe('UTC');
  });

  it('does not throw on a garbage timezone; it degrades to UTC', () => {
    const r = resolveSupportChannel({ plan: 'solo', timezone: 'Not/AZone', now: AT, config: CONFIG });
    expect(r.window.timezoneLabel).toBe('UTC');
    expect(r.window.startLocal).toBe('12:00');
  });

  it('gives Pro the WhatsApp channel and Solo only email', () => {
    const pro = resolveSupportChannel({ plan: 'pro', timezone: null, now: AT, config: CONFIG });
    expect(pro.whatsappHref).toBe('https://wa.me/15550000000');
    const solo = resolveSupportChannel({ plan: 'solo', timezone: null, now: AT, config: CONFIG });
    expect(solo.whatsappHref).toBeNull();
  });

  it('never fabricates a WhatsApp number when none is configured', () => {
    const pro = resolveSupportChannel({
      plan: 'pro',
      timezone: null,
      now: AT,
      config: { ...CONFIG, whatsappE164: null },
    });
    expect(pro.whatsappHref).toBeNull();
    expect(pro.whatsappE164).toBeNull();
  });

  it('tightens the response target as the plan goes up', () => {
    const targets = (['anonymous', 'solo', 'pro', 'custom'] as const).map(
      (plan) => resolveSupportChannel({ plan, timezone: null, now: AT, config: CONFIG }).responseTargetHours,
    );
    expect(targets).toEqual([48, 24, 8, 4]);
  });

  it('always exposes an email href', () => {
    const r = resolveSupportChannel({ plan: 'anonymous', timezone: null, now: AT, config: CONFIG });
    expect(r.emailHref).toBe('mailto:help@example.com');
  });

  it('ships a market-neutral default config', () => {
    expect(DEFAULT_SUPPORT_CONFIG.whatsappE164).toBeNull();
    expect(DEFAULT_SUPPORT_CONFIG.hoursUtc).toMatch(/^\d{2}:\d{2}-\d{2}:\d{2}$/);
    expect(DEFAULT_SUPPORT_CONFIG.days).toEqual(['mon', 'tue', 'wed', 'thu', 'fri']);
  });

  it('rejects a malformed hours window and falls back to the default', () => {
    const r = resolveSupportChannel({
      plan: 'solo',
      timezone: null,
      now: AT,
      config: { ...CONFIG, hoursUtc: 'nonsense' },
    });
    expect(r.window.startLocal).toBe(DEFAULT_SUPPORT_CONFIG.hoursUtc.slice(0, 5));
  });

  it('drops unknown day tokens and falls back when nothing valid remains', () => {
    const r = resolveSupportChannel({
      plan: 'solo',
      timezone: null,
      now: AT,
      config: { ...CONFIG, days: ['mon', 'funday'] as never },
    });
    expect(r.window.days).toEqual(['mon']);
    const empty = resolveSupportChannel({
      plan: 'solo',
      timezone: null,
      now: AT,
      config: { ...CONFIG, days: [] },
    });
    expect(empty.window.days).toEqual(DEFAULT_SUPPORT_CONFIG.days);
  });
});

describe('supportEmailLine', () => {
  it('is a single plain-text line naming the email and the target', () => {
    const line = supportEmailLine(
      resolveSupportChannel({ plan: 'pro', timezone: 'Asia/Dubai', now: AT, config: CONFIG }),
    );
    expect(line).toContain('help@example.com');
    expect(line).toContain('8');
    expect(line).not.toMatch(/[\n\r]/);
    expect(line).not.toMatch(/[–—]/);
  });
});

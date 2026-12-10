import { describe, expect, it } from 'vitest';
import {
  HOT_THRESHOLD_MS,
  WARM_THRESHOLD_MS,
  formatBuyerLabel,
  formatBuyerPhone,
  formatPrefsPhone,
  leadTemperature,
  timeAgo,
} from '../src/lib/lead-temperature';

const NOW = new Date('2026-05-23T12:00:00Z');

describe('leadTemperature boundary math', () => {
  it('null/undefined → cold (no activity, the lead never replied)', () => {
    expect(leadTemperature(null, NOW)).toBe('cold');
    expect(leadTemperature(undefined, NOW)).toBe('cold');
  });

  it('right at the HOT boundary (exactly 2 days) is still hot', () => {
    const justInside = new Date(NOW.getTime() - HOT_THRESHOLD_MS);
    expect(leadTemperature(justInside, NOW)).toBe('hot');
  });

  it('one second past the HOT boundary drops to warm', () => {
    const justOutside = new Date(NOW.getTime() - HOT_THRESHOLD_MS - 1000);
    expect(leadTemperature(justOutside, NOW)).toBe('warm');
  });

  it('right at the WARM boundary (exactly 14 days) is still warm', () => {
    const justInside = new Date(NOW.getTime() - WARM_THRESHOLD_MS);
    expect(leadTemperature(justInside, NOW)).toBe('warm');
  });

  it('one second past the WARM boundary drops to cold', () => {
    const justOutside = new Date(NOW.getTime() - WARM_THRESHOLD_MS - 1000);
    expect(leadTemperature(justOutside, NOW)).toBe('cold');
  });

  it('handles ISO string inputs', () => {
    const hot = new Date(NOW.getTime() - 60_000).toISOString();
    expect(leadTemperature(hot, NOW)).toBe('hot');
  });

  it('garbage timestamps fall back to cold rather than throwing', () => {
    expect(leadTemperature('not-a-date', NOW)).toBe('cold');
  });
});

describe('timeAgo', () => {
  it('null → null (caller falls back to a "no activity" caption)', () => {
    expect(timeAgo(null, 'en', NOW)).toBeNull();
  });

  it('formats minutes / hours / days / months in the requested locale', () => {
    expect(timeAgo(new Date(NOW.getTime() - 5 * 60_000), 'en', NOW)).toMatch(/min/);
    expect(timeAgo(new Date(NOW.getTime() - 3 * 3600_000), 'en', NOW)).toMatch(/hr|hour/);
    expect(timeAgo(new Date(NOW.getTime() - 4 * 86400_000), 'en', NOW)).toMatch(/day/);
    expect(timeAgo(new Date(NOW.getTime() - 90 * 86400_000), 'en', NOW)).toMatch(/mo|month/);
  });
});

describe('formatBuyerPhone', () => {
  it('strips the WhatsApp JID suffix and prefixes +', () => {
    expect(formatBuyerPhone('5491133334444@s.whatsapp.net')).toBe('+5491133334444');
  });

  it('returns null for web buyers (not a phone number)', () => {
    expect(formatBuyerPhone('web:abc123')).toBeNull();
  });

  it('returns null when the JID does not look like a phone number', () => {
    expect(formatBuyerPhone('not-a-phone@example.com')).toBeNull();
  });
});

describe('formatPrefsPhone', () => {
  it('normalizes a captured web-chat phone onto E.164', () => {
    expect(formatPrefsPhone('+54 9 11 5555-1234')).toBe('+5491155551234');
  });

  it('returns null for missing or junk values', () => {
    expect(formatPrefsPhone(undefined)).toBeNull();
    expect(formatPrefsPhone('web:session')).toBeNull();
  });
});

describe('formatBuyerLabel (UX-REVIEW-2026-05-23 M4)', () => {
  it('prefers a captured buyer_name over any JID-derived label', () => {
    expect(
      formatBuyerLabel({
        buyerJid: '5491133334444@s.whatsapp.net',
        buyerName: 'Priya Patel',
        webFallback: 'Web visitor',
      }),
    ).toBe('Priya Patel');
  });

  it('falls back to a formatted phone for WhatsApp JIDs without a name', () => {
    expect(
      formatBuyerLabel({
        buyerJid: '5491133334444@s.whatsapp.net',
        buyerName: null,
        webFallback: 'Web visitor',
      }),
    ).toBe('+5491133334444');
  });

  it('uses the webFallback label for web: JIDs without a name', () => {
    expect(
      formatBuyerLabel({
        buyerJid: 'web:seed_buyer_priya',
        buyerName: null,
        webFallback: 'Web visitor',
      }),
    ).toBe('Web visitor');
  });

  it('treats empty / whitespace buyer_name as missing', () => {
    expect(
      formatBuyerLabel({
        buyerJid: 'web:seed_buyer_priya',
        buyerName: '   ',
        webFallback: 'Web visitor',
      }),
    ).toBe('Web visitor');
  });

  it('never renders a raw JID, device suffix, @lid, or web: session id', () => {
    expect(
      formatBuyerLabel({
        buyerJid: 'unknown-shape',
        buyerName: null,
        webFallback: 'Web visitor',
      }),
    ).toBe('Web visitor');
    expect(
      formatBuyerLabel({
        buyerJid: '5491133334444:12@s.whatsapp.net',
        buyerName: null,
        webFallback: 'Web visitor',
      }),
    ).toBe('+5491133334444');
    expect(
      formatBuyerLabel({
        buyerJid: '123456789012345@lid',
        buyerName: null,
        webFallback: 'Web visitor',
      }),
    ).toBe('+123456789012345');
    const leaked = formatBuyerLabel({
      buyerJid: 'abc@lid',
      buyerName: null,
      webFallback: 'Web visitor',
    });
    expect(leaked).toBe('Web visitor');
    expect(leaked).not.toMatch(/@|web:/i);
  });

  it('uses waFallback for BSUID JIDs without a name (not Web visitor)', () => {
    expect(
      formatBuyerLabel({
        buyerJid: 'US.13491208655302741918@bsuid.kapso',
        buyerName: null,
        webFallback: 'Web visitor',
        waFallback: 'WhatsApp contact',
      }),
    ).toBe('WhatsApp contact');
    expect(
      formatBuyerLabel({
        buyerJid: 'US.13491208655302741918@bsuid.kapso',
        buyerName: '@testusername',
        webFallback: 'Web visitor',
        waFallback: 'WhatsApp contact',
      }),
    ).toBe('@testusername');
  });
});
